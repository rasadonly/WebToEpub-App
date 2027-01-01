import { useState, useCallback, useRef, useEffect, startTransition } from 'react';
import { ConversionProgress } from '@/types';
import { ConversionFormData } from '@/components/ConversionForm';
import { useToast } from '@/hooks/use-toast';
import {
  engineFetchTocLive,
  enginePackEpub,
  engineAbort,
  EngineChapter,
} from '@/utils/webtoepub/bridge';
import { fetchChapterLinksLive, fetchChaptersFull, ChapterLink, siteKey } from '@/utils/localWorker';
import { ChapterData } from '@/types';
import { getSiteConfig } from '@/utils/siteConfigs';
import {
  isBackendEnabled,
  isBackendSupportedUrlAsync,
  backendToc,
  backendStartJob,
  backendCancelJob,
  backendDownload,
  pollJob,
  getActiveJobId,
  clearActiveJobId,
  BackendJob,
} from '@/utils/backend';
import { saveRecentDownload } from '@/utils/recentDownloads';
import { BookPart, partTitle } from '@/utils/slowSites';


export interface ChapterItem {
  id: string;
  url: string;
  title: string;
}

/** Same-URL comparison for the finished-job guard (ignores trailing slashes). */
function sameTocUrl(a: string, b: string): boolean {
  const norm = (u: string) => u.trim().replace(/\/+$/, '');
  return norm(a) === norm(b);
}

export function useEpubConverter() {
  const { toast } = useToast();
  const [progress, setProgress] = useState<ConversionProgress>({
    status: 'idle',
    currentChapter: 0,
    totalChapters: 0,
    message: 'Ready to convert',
  });
  const [logs, setLogs] = useState<string[]>([]);
  const [chapterList, setChapterList] = useState<ChapterItem[] | null>(null);
  const [pendingData, setPendingData] = useState<ConversionFormData | null>(null);
  // Accumulates chapters across async batches without stale-closure issues.
  const liveChaptersRef = useRef<ChapterItem[]>([]);
  // Server-side job (Heroku backend) — survives closing the page.
  const jobIdRef = useRef<string | null>(null);
  // Finished server job whose EPUB is ready to download. Guards the completed
  // screen against a re-fetch (spontaneous or "Refetch Chapters") for the same
  // URL wiping the Download button before the user taps it. Cleared when the
  // user resets, stops, or starts a new conversion.
  const finishedJobRef = useRef<{ id: string; tocUrl: string } | null>(null);
  const stopPollRef = useRef<null | (() => void)>(null);
  const [serverJob, setServerJob] = useState<BackendJob | null>(null);

  const addLog = useCallback((message: string) => {
    setLogs(prev => [...prev, `${new Date().toLocaleTimeString()}: ${message}`]);
  }, []);

  const updateProgress = useCallback((update: Partial<ConversionProgress>) => {
    setProgress(prev => ({ ...prev, ...update }));
  }, []);

  /** Reflects a server job into the local progress UI. */
  const applyJob = useCallback(
    (job: BackendJob) => {
      setServerJob(job);
      if (job.status === 'done') {
        finishedJobRef.current = { id: job.id, tocUrl: job.tocUrl || '' };
        updateProgress({
          status: 'complete',
          currentChapter: job.completed,
          totalChapters: job.total,
          message: 'Conversion completed on the server — ready to download.',
        });
      } else if (job.status === 'error') {
        updateProgress({ status: 'error', message: `Error: ${job.error || 'server job failed'}` });
        clearActiveJobId();
      } else if (job.status === 'cancelled') {
        updateProgress({ status: 'error', message: 'Stopped by user.' });
        clearActiveJobId();
      } else {
        updateProgress({
          status: 'processing-chapters',
          currentChapter: job.completed,
          totalChapters: job.total,
          message: `${job.phase} (${job.completed}/${job.total || '…'})`,
        });
      }
    },
    [updateProgress]
  );

  // Resume an unfinished server job after a reload / reopened tab.
  useEffect(() => {
    if (!isBackendEnabled()) return;
    const id = getActiveJobId();
    if (!id) return;
    jobIdRef.current = id;
    stopPollRef.current = pollJob(id, j => {
      applyJob(j);
      if (j.status === 'done') {
        addLog('Resuming completed server job — downloading EPUB…');
        backendDownload(j)
          .then(() => clearActiveJobId())
          .catch(err => addLog(`Download failed: ${(err as Error).message}`));
        toast({
          title: 'Success!',
          description: `Server job finished. Downloading EPUB…`,
          duration: 5000,
        });
      }
    });
    return () => stopPollRef.current?.();
  }, [applyJob, addLog, toast]);


  const fetchChapters = useCallback(
    async (data: ConversionFormData) => {
      try {
        // A finished job for this same URL is already showing its Download
        // button — a re-fetch here would reset progress to "fetching" and
        // wipe the completed screen before the user taps it. Keep the
        // finished state; a different URL still fetches normally, and
        // Reset clears this guard.
        const done = finishedJobRef.current;
        if (done && sameTocUrl(data.tocUrl, done.tocUrl)) {
          addLog('This book is already converted — your EPUB is ready to download.');
          toast({
            title: 'Already converted',
            description: 'Your finished EPUB is ready — use the Download EPUB button below.',
          });
          return;
        }
        setLogs([]);
        setChapterList(null);
        liveChaptersRef.current = [];
        setPendingData(data);
        updateProgress({
          status: 'fetching-toc',
          currentChapter: 0,
          totalChapters: 0,
          message: 'Fetching chapters…',
        });
        addLog('Starting chapter fetch');
        addLog(`TOC: ${data.tocUrl}`);

        const siteConfig = getSiteConfig(data.tocUrl);
        const isKnownSite = !!siteConfig;

        /** Called each time a batch of chapter links arrives — updates UI live. */
        const onBatch = (batch: ChapterLink[] | EngineChapter[]) => {
          // Skip links already in the list so a retry/fallback never duplicates
          // or restarts the chapter list mid-way.
          const seen = new Set(liveChaptersRef.current.map(c => c.url));
          const unique = (batch as ChapterLink[]).filter(c => {
            if (!c?.url || seen.has(c.url)) return false;
            seen.add(c.url);
            return true;
          });
          if (unique.length === 0) return;
          const newItems: ChapterItem[] = unique.map((c, i) => ({
            id: `${liveChaptersRef.current.length + i}-${c.url}`,
            url: c.url,
            title: c.title || `Chapter ${liveChaptersRef.current.length + i + 1}`,
          }));
          liveChaptersRef.current = [...liveChaptersRef.current, ...newItems];
          const snapshot = [...liveChaptersRef.current];
          // Use startTransition so chapter list re-renders are low-priority —
          // keeps button clicks and inputs instant even when streaming 500+ chapters.
          startTransition(() => {
            setChapterList(snapshot);
            updateProgress({
              status: 'fetching-toc',
              totalChapters: snapshot.length,
              message: `Found ${snapshot.length} chapter${snapshot.length === 1 ? '' : 's'}…`,
            });
          });
        };

        let usedFastPath = false;

        // Server backend: only for sites that have a dedicated server-side parser.
        // Everything else goes straight to the browser engine (386 parsers).
        if (isBackendEnabled() && (await isBackendSupportedUrlAsync(data.tocUrl))) {
          try {
            addLog('Fetching chapter list from the server (streaming)…');
            // Never-short: backendToc resolves only on done complete:true.
            // Batches before that are a preview, not a convertible list.
            const { chapters, complete } = await backendToc(data.tocUrl, data.tocSelector, (items) => {
              if (items.length > 0) onBatch(items as ChapterLink[]);
            }, { mode: 'convert' });
            if (complete && chapters?.length) {
              // Final list is authoritative (order/total), replace preview.
              liveChaptersRef.current = chapters.map((c, i) => ({
                id: `${i}-${c.url}`, url: c.url, title: c.title || `Chapter ${i + 1}`,
              }));
              setChapterList([...liveChaptersRef.current]);
              usedFastPath = true;
              addLog(`Server returned ${liveChaptersRef.current.length} chapters`);
            }
          } catch (e) {
            // NovelCool manga is terminal: the server says so explicitly, and
            // no direct/engine fallback can fix it — surface it instead of
            // falling through to "No chapter links found". This message must
            // match the server's verbatim (server/src/fetcher.js).
            if ((e as Error).message === "This is a manga, currently we don't support manga.") throw e;
            if (liveChaptersRef.current.length > 0) {
              // NEVER keep a partial preview as the book: discard it and
              // fall through to the next complete-list route.
              addLog(`Server chapter list incomplete (${(e as Error).message}); discarding ${liveChaptersRef.current.length} preview chapters, trying another way…`);
              liveChaptersRef.current = [];
              setChapterList(null);
            } else {
              addLog(`Server TOC fetch failed (${(e as Error).message}), falling back…`);
            }
          }
        }

        if (!usedFastPath && isKnownSite) {
          try {
            addLog(`Fast-fetching via direct parser (${siteConfig!.name})…`);
            await fetchChapterLinksLive(data.tocUrl, data.tocSelector, onBatch);
            if (liveChaptersRef.current.length > 0) {
              usedFastPath = true;
              addLog(`Direct fetch complete: ${liveChaptersRef.current.length} chapters`);
            }
          } catch (fastErr) {
            addLog(`Direct fetch failed (${(fastErr as Error).message}), trying engine…`);
            liveChaptersRef.current = [];
            setChapterList(null);
          }
        }

        if (!usedFastPath) {
          updateProgress({ message: 'Loading WebToEpub engine…' });
          addLog('Using WebToEpub engine (streaming)…');
          await engineFetchTocLive(data.tocUrl, onBatch);
          addLog(`Engine fetch complete: ${liveChaptersRef.current.length} chapters`);
        }

        if (liveChaptersRef.current.length === 0) {
          throw new Error('No chapter links found. This site may not be supported.');
        }

        // Apply pre-filter range if set.
        let items = liveChaptersRef.current;
        if (!data.chapterRange.useAll) {
          const startIndex = Math.max(0, data.chapterRange.start - 1);
          const endIndex = Math.min(items.length, data.chapterRange.end);
          items = items.slice(startIndex, endIndex);
          addLog(`Filtered to chapters ${startIndex + 1}–${endIndex}`);
        }

        liveChaptersRef.current = items;
        setChapterList([...items]);
        updateProgress({
          status: 'idle',
          totalChapters: items.length,
          message: `${items.length} chapters ready. Review below, then Generate EPUB.`,
        });
        addLog(`Ready: ${items.length} chapters loaded.`);
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'An unknown error occurred';
        updateProgress({ status: 'error', message: `Error: ${errorMessage}` });
        addLog(`Fetch failed: ${errorMessage}`);
        toast({
          title: 'Fetch Failed',
          description: errorMessage,
          variant: 'destructive',
          duration: 8000,
        });
      }
    },
    [addLog, updateProgress, toast]
  );


  const generateFromChapters = useCallback(
    async (orderedChapters: ChapterItem[], part?: BookPart) => {
      if (!pendingData) return;
      const data = pendingData;
      try {
        // A new conversion supersedes any finished job for the old book.
        finishedJobRef.current = null;
        if (orderedChapters.length === 0) {
          throw new Error('No chapters selected.');
        }

        const bookTitle = data.metadata.title || 'Novel';
        const title = part ? partTitle(bookTitle, part) : bookTitle;
        const meta = {
          title,
          author: data.metadata.author || 'Unknown Author',
          description: data.metadata.description || '',
          language: data.metadata.language || 'en',
          fileName: part ? `${title}.epub` : data.metadata.fileName || `${data.metadata.title || 'novel'}.epub`,
          coverUrl: data.metadata.coverUrl || '',
          tocUrl: data.tocUrl,
        };

        // --- Server-side conversion (keeps running if the page is closed) ---
        if (isBackendEnabled() && (await isBackendSupportedUrlAsync(data.tocUrl))) {
          try {
            updateProgress({
              status: 'processing-chapters',
              currentChapter: 0,
              totalChapters: orderedChapters.length,
              message: 'Starting server conversion…',
            });
            addLog(`Sending ${orderedChapters.length} chapters to the server…`);
            const job = await backendStartJob({
              tocUrl: data.tocUrl,
              chapters: orderedChapters.map(c => ({ url: c.url, title: c.title })),
              metadata: meta,
            });
            jobIdRef.current = job.id;
            addLog(`Server job started (${job.id}). You can close this page safely.`);
            stopPollRef.current?.();
            stopPollRef.current = pollJob(job.id, j => {
              applyJob(j);
              if (j.status === 'done') {
                addLog('Server finished — downloading EPUB…');
                backendDownload(j)
                  .then(() => clearActiveJobId())
                  .catch(err => addLog(`Download failed: ${(err as Error).message}`));
                toast({
                  title: 'Success!',
                  description: `Converted ${j.completed} chapters on the server.`,
                  duration: 5000,
                });
              }
            });
            return;
          } catch (serverErr) {
            addLog(
              `Server conversion unavailable (${(serverErr as Error).message}) — converting in browser…`
            );
          }
        }

        updateProgress({
          status: 'processing-chapters',
          currentChapter: 0,
          totalChapters: orderedChapters.length,
          message: `Fetching ${orderedChapters.length} chapters and packing EPUB…`,
        });
        addLog(
          `Handing ${orderedChapters.length} chapters to the engine for fetch + pack`
        );

        const hostname = (() => { try { return new URL(data.tocUrl).hostname; } catch { return ''; } })();
        const key = siteKey(hostname);
        const hasDirectParser = key !== 'generic' && key !== '';

        if (hasDirectParser) {
          // Known site: pre-fetch 10 in parallel with our own parsers, then pack with JSZip.
          // Load the packer before downloading, so a failed load costs nothing.
          const { generateEpub, missingChapterContent } = await import('@/utils/epubGenerator');
          const total = orderedChapters.length;
          updateProgress({
            status: 'processing-chapters',
            currentChapter: 0,
            totalChapters: total,
            message: `Downloading ${total} chapters (0/${total})`,
          });
          addLog(`Pre-fetching ${total} chapters in parallel (10 at a time)…`);

          const urls = orderedChapters.map(c => c.url);
          const selector = data.contentSelector || '';

          const htmlContents = await fetchChaptersFull(
            urls,
            selector,
            (current, total) => {
              updateProgress({
                status: 'processing-chapters',
                currentChapter: current,
                totalChapters: total,
                message: `Downloading ${total} chapters (${current}/${total})`,
              });
            }
          );

          addLog(`Pre-fetch done — packing EPUB…`);
          updateProgress({
            status: 'processing-chapters',
            currentChapter: total,
            totalChapters: total,
            message: `Packing EPUB…`,
          });

          const chapterDataList: ChapterData[] = orderedChapters.map((c, i) => ({
            title: c.title,
            content: htmlContents[i] || missingChapterContent(c.url),
            url: c.url,
            index: i,
          }));

          await generateEpub(chapterDataList, {
            title: meta.title,
            author: meta.author,
            language: meta.language,
            description: meta.description,
            fileName: meta.fileName,
            coverUrl: meta.coverUrl,
          });
        } else {
          // Unknown/generic site: let the WebToEpub engine handle fetch + pack.
          addLog('Using engine for fetch + pack (generic site)…');
          await enginePackEpub(orderedChapters, meta, ({ current, total, message }) => {
            updateProgress({
              currentChapter: current,
              totalChapters: total || orderedChapters.length,
              message: message
                ? `${message} — fetching chapters…`
                : `Fetching ${orderedChapters.length} chapters and packing EPUB…`,
            });
          });
        }

        saveRecentDownload({
          id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: data.metadata.title || 'Novel',
          author: data.metadata.author || '',
          size: 150000,
        });

        updateProgress({
          status: 'complete',
          message: 'Conversion completed successfully!',
        });
        addLog(`EPUB file generated and downloaded: ${data.metadata.title}.epub`);

        toast({
          title: 'Success!',
          description: `Successfully converted ${orderedChapters.length} chapters to EPUB format.`,
          duration: 5000,
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'An unknown error occurred';
        updateProgress({ status: 'error', message: `Error: ${errorMessage}` });
        addLog(`Conversion failed: ${errorMessage}`);
        toast({
          title: 'Conversion Failed',
          description: errorMessage,
          variant: 'destructive',
          duration: 10000,
        });
      }
    },
    [pendingData, addLog, updateProgress, toast, applyJob]
  );


  const resetConverter = useCallback(() => {
    setProgress({
      status: 'idle',
      currentChapter: 0,
      totalChapters: 0,
      message: 'Ready to convert',
    });
    setLogs([]);
    setChapterList(null);
    setPendingData(null);
    finishedJobRef.current = null;
  }, []);

  const stopConversion = useCallback(async () => {
    addLog('Stop requested — aborting…');
    stopPollRef.current?.();
    stopPollRef.current = null;
    if (jobIdRef.current) {
      try {
        await backendCancelJob(jobIdRef.current);
      } catch {
        /* ignore */
      }
      jobIdRef.current = null;
      setServerJob(null);
      finishedJobRef.current = null;
    }
    await engineAbort();
    updateProgress({ status: 'error', message: 'Stopped by user.' });
    toast({
      title: 'Stopped',
      description: 'Conversion was cancelled.',
      duration: 4000,
    });
  }, [addLog, updateProgress, toast]);

  /** Manually re-download a finished server job (e.g. after reopening the page). */
  const downloadServerJob = useCallback(async () => {
    if (!serverJob || !serverJob.ready) return;
    try {
      addLog('Downloading EPUB from the server…');
      await backendDownload(serverJob);
      clearActiveJobId();
      addLog('EPUB downloaded successfully.');
    } catch (err) {
      const msg = (err as Error).message;
      addLog(`Download failed: ${msg}`);
      toast({
        title: 'Download Failed',
        description: msg,
        variant: 'destructive',
      });
    }
  }, [serverJob, addLog, toast]);


  const isFetchingToc = progress.status === 'fetching-toc';
  const isGenerating =
    progress.status === 'processing-chapters' || progress.status === 'generating-epub';

  return {
    progress,
    logs,
    chapterList,
    setChapterList,
    fetchChapters,
    generateFromChapters,
    resetConverter,
    stopConversion,
    isFetchingToc,
    isGenerating,
    isConverting: isFetchingToc || isGenerating,
    serverJob,
    downloadServerJob,
  };

}
