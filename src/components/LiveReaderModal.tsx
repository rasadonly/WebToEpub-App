import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, ExternalLink, Globe, List, Loader2, Maximize2, RotateCcw, Type, Volume2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChapterDrawer, ChapterList, ExitFullPage, IconButton, ListenBar, ReaderHeader, ReaderShell, SettingsPanel, type ChapterItem } from '@/components/reader/parts';
import { chapterBlocks, type Block } from '@/components/reader/chapterHtml';
import { fontCss, useReaderPrefs } from '@/components/reader/prefs';
import { canReadAloud, useReadAloud } from '@/components/reader/useReadAloud';
import { engineFetchTocLive, engineFetchChapter, engineGetBookInfo } from '@/utils/webtoepub/bridge';
import { backendToc, backendChapter, trackReaderEvent } from '@/utils/backend';

interface LiveReaderModalProps {
  url?: string;
  open: boolean;
  onClose: () => void;
}

type View = 'url' | 'loading' | 'details' | 'reader';

interface BookInfo {
  title: string;
  author: string;
  description: string;
  coverUrl: string;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Reader tracking dedupe: StrictMode/remounts must not double-count
// one open or one chapter view (2s window, same target).
let lastTracked = { key: '', at: 0 };
function trackOnce(event: 'open' | 'chapter', sourceUrl: string) {
  const key = `${event}:${sourceUrl}`;
  const now = Date.now();
  if (lastTracked.key === key && now - lastTracked.at < 2000) return;
  lastTracked = { key, at: now };
  trackReaderEvent(event, sourceUrl);
}

/** The link as typed, with https:// added when it is missing; null if it is not a link. */
function asLink(typed: string): string | null {
  const text = typed.trim();
  try {
    const link = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    return link.hostname.includes('.') && !/\s/.test(text) ? link.href : null;
  } catch {
    return null;
  }
}

export function LiveReaderModal({ url, open, onClose }: LiveReaderModalProps) {
  const [prefs, setPrefs] = useReaderPrefs();
  const [view, setView] = useState<View>('url');
  const [inputUrl, setInputUrl] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [book, setBook] = useState<BookInfo | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [chapters, setChapters] = useState<(ChapterItem & { url: string })[]>([]);
  const [chapterIndex, setChapterIndex] = useState(-1);
  const [chapterTitle, setChapterTitle] = useState('');
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [tocLoading, setTocLoading] = useState(false);
  const [atEnd, setAtEnd] = useState(false);

  const [panel, setPanel] = useState<'chapters' | 'settings' | null>(null);
  const [listenOpen, setListenOpen] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  // Numbers the latest book and chapter request, so a slow older answer can
  // never replace what was opened after it.
  const bookRequest = useRef(0);
  const chapterRequest = useRef(0);

  const hasNext = chapterIndex < chapters.length - 1;

  const loadBook = useCallback(async (target: string) => {
    const id = ++bookRequest.current;
    const current = () => id === bookRequest.current;
    const slug = target.split('/').filter(Boolean).pop() || '';
    const infoFrom = (meta: Record<string, string>): BookInfo => ({
      title: meta.title || slug.replace(/[-_]+/g, ' ').trim() || 'Untitled',
      author: meta.author || '',
      description: meta.description || '',
      coverUrl: meta.cover || '',
    });
    const show = (info: BookInfo, list: { url: string; title: string }[], loadingRest: boolean) => {
      if (!current()) return;
      setCoverFailed(false);
      setBook(info);
      setChapters(list.map((c, i) => ({ key: `${i}-${c.url}`, url: c.url, label: (c.title || `Chapter ${i + 1}`).trim() })));
      setTocLoading(loadingRest);
      setView('details');
    };
    trackOnce('open', target);
    setError(null);
    setPanel(null);
    setChapterIndex(-1);
    setTocLoading(true);
    setView('loading');
    setStatus('Loading the book…');

    // Reader auto-adapt budget (1 Jan 2027): open on the first batch,
    // labelled loading-rest until done complete:true. No chapters within
    // 25s -> race the plugin engine WITHOUT abandoning the server crawl
    // (it keeps running in the shared server cache); first usable list
    // wins, loser cancelled via AbortSignal. Idle 30s between batches is
    // enforced in backendToc; no total cap while progress arrives.
    const serverCtrl = new AbortController();
    const pluginCtrl = new AbortController();
    let winner: 'server' | 'plugin' | null = null;
    let serverMeta: Record<string, string> = {};
    const preview: { url: string; title: string }[] = [];
    const previewSeen = new Set<string>();
    const addPreview = (items: { url: string; title: string }[]) => {
      for (const c of items) {
        if (c?.url && !previewSeen.has(c.url)) { previewSeen.add(c.url); preview.push(c); }
      }
      if (preview.length) show(infoFrom(serverMeta), [...preview], true);
    };

    const runPlugin = async () => {
      const list: { url: string; title: string }[] = [];
      const seen = new Set<string>();
      const done = await engineFetchTocLive(target, (batch) => {
        if (winner === 'server') return;
        if (!winner && batch.length) { winner = 'plugin'; serverCtrl.abort(); }
        for (const c of batch) if (!seen.has(c.url)) { seen.add(c.url); list.push(c); }
        if (list.length) show(infoFrom(serverMeta), [...list], true);
      }, 120_000, pluginCtrl.signal);
      const info = await engineGetBookInfo().catch(() => null);
      return { list: done.length ? done : list, info };
    };

    let raceTimer = 0;
    try {
      const serverPromise = backendToc(target, '', (items, meta) => {
        if (meta) serverMeta = { ...serverMeta, ...meta };
        if (winner === 'plugin') return;
        if (items.length && !winner) { winner = 'server'; pluginCtrl.abort(); }
        if (items.length) addPreview(items);
        else if (preview.length) show(infoFrom(serverMeta), [...preview], true);
      }, { mode: 'reader', signal: serverCtrl.signal });
      // First-batch deadline: start the plugin race, keep server running.
      const pluginPromise = new Promise<Awaited<ReturnType<typeof runPlugin>>>((resolve, reject) => {
        raceTimer = window.setTimeout(() => {
          if (winner || !current()) return;
          setStatus('Still working — trying another way to open this site…');
          runPlugin().then(resolve, reject);
        }, 25_000);
      });
      pluginPromise.catch(() => { /* loser/fallback handled below */ });
      try {
        const { chapters: list, meta, complete } = await Promise.race([
          serverPromise.then(r => ({ kind: 'server' as const, ...r })),
          pluginPromise.then(r => ({ kind: 'plugin' as const, chapters: r.list, meta: serverMeta, complete: true, info: r.info })),
        ]);
        if (!current()) return;
        if (!complete || !list.length) throw new Error('No chapters found');
        window.clearTimeout(raceTimer);
        show(infoFrom(meta), list, false);
      } catch (serverErr) {
        if (!current()) return;
        if (winner === 'plugin') throw serverErr;
        // Server failed (incl. incomplete after a preview): plugin fallback.
        window.clearTimeout(raceTimer);
        setStatus('Still working — trying another way to open this site…');
        const { list, info } = await runPlugin();
        if (!current()) return;
        if (!list.length) throw new Error('No chapters found');
        show(info?.title ? info : infoFrom(serverMeta), list, false);
      }
    } catch (e) {
      if (!current()) return;
      setTocLoading(false);
      setError(`We could not find a chapter list at that link. Check that it is the book’s own page. (${messageOf(e)})`);
      setView('url');
    } finally {
      window.clearTimeout(raceTimer);
    }
  }, []);

  /** Shows a chapter and returns its text; null when it failed or another was opened. */
  const showChapter = async (index: number): Promise<Block[] | null> => {
    const chapter = chapters[index];
    if (!chapter) return null;
    const id = ++chapterRequest.current;
    const current = () => id === chapterRequest.current;
    setChapterIndex(index);
    setChapterTitle(chapter.label);
    setView('reader');
    setPanel(null);
    setBlocks([]);
    setChapterError(null);
    setLoadingChapter(true);
    setProgress(0);
    setAtEnd(false);
    viewportRef.current?.scrollTo({ top: 0 });
    try {
      let title = chapter.label;
      let next: Block[] = [];
      try {
        next = chapterBlocks(await backendChapter(chapter.url), title);
      } catch { /* the browser reader below */ }
      if (!current()) return null;
      if (!next.length) {
        const c = await engineFetchChapter(chapter.url, chapter.label);
        if (!current()) return null;
        title = c.title || title;
        next = chapterBlocks(c.html, title);
      }
      if (!next.length) throw new Error('The page has no chapter text');
      trackOnce('chapter', chapter.url);
      setBlocks(next);
      setChapterTitle(title);
      viewportRef.current?.focus({ preventScroll: true });
      return next;
    } catch (e) {
      if (current()) setChapterError(`The site did not give us this chapter. It may be busy, or blocking us. (${messageOf(e)})`);
      return null;
    } finally {
      if (current()) setLoadingChapter(false);
    }
  };

  const reading = useReadAloud<Block>({
    prefs,
    onSpeak: (_, i) => {
      viewportRef.current?.querySelector(`[data-block="${i}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    onEnd: async () => {
      const items = hasNext ? await showChapter(chapterIndex + 1) : null;
      return items && { items, index: 0 };
    },
    onError: setChapterError,
  });

  const openChapter = (index: number) => {
    if (index < 0 || index >= chapters.length) return;
    reading.stop();
    void showChapter(index);
  };

  const leaveChapter = () => {
    chapterRequest.current++;
    reading.stop();
    setPanel(null);
    setFullPage(false);
    setLoadingChapter(false);
    setView('details');
  };

  const leaveBook = () => {
    bookRequest.current++;
    setView('url');
  };

  useEffect(() => {
    if (!open) return;
    if (url) {
      setInputUrl(url);
      void loadBook(url);
    }
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps
      bookRequest.current++; chapterRequest.current++;
    };
  }, [open, url, loadBook]);

  const onScroll = () => {
    const el = viewportRef.current;
    if (!el || !blocks.length) return;
    const max = el.scrollHeight - el.clientHeight;
    setProgress(max > 0 ? Math.min(100, Math.round((el.scrollTop / max) * 100)) : 100);
    setAtEnd(max > 0 && el.scrollTop >= max - 4);
  };

  // Resting at the very end opens the next chapter; scrolling back up cancels it.
  const willAdvance = view === 'reader' && prefs.autoAdvance && atEnd && hasNext && !loadingChapter && !panel && reading.status === 'idle';
  const openNext = useRef(() => {});
  openNext.current = () => openChapter(chapterIndex + 1);
  useEffect(() => {
    if (!willAdvance) return;
    const timer = window.setTimeout(() => openNext.current(), 2000);
    return () => window.clearTimeout(timer);
  }, [willAdvance]);

  const toggleListening = () => {
    if (reading.status === 'playing') return reading.pause();
    if (reading.status === 'paused') return reading.resume();
    // Start at the first paragraph on screen, not at the top of the chapter.
    const top = viewportRef.current?.getBoundingClientRect().top ?? 0;
    const onScreen = Array.from(viewportRef.current?.querySelectorAll('[data-block]') || [])
      .findIndex((el) => el.getBoundingClientRect().bottom > top + 24);
    reading.play(blocks, onScreen);
  };

  const onKey = (key: string) => {
    if (key === 'Escape') {
      if (panel) setPanel(null);
      else if (fullPage) setFullPage(false);
      else onClose();
    } else if (view === 'reader' && key === 'ArrowRight') openChapter(chapterIndex + 1);
    else if (view === 'reader' && key === 'ArrowLeft') openChapter(chapterIndex - 1);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const link = asLink(inputUrl);
    if (link) void loadBook(link);
    else setError('That is not a web address. Copy the link of the book’s page and paste it here.');
  };

  if (!open) return null;

  const togglePanel = (name: 'chapters' | 'settings') => setPanel((p) => (p === name ? null : name));

  return (
    <ReaderShell label="Live Reader" theme={prefs.theme} onKey={onKey}>
      {!(fullPage && view === 'reader') && (
        <ReaderHeader
          lead={view === 'reader' ? <IconButton icon={ArrowLeft} label="Back to the book" onClick={leaveChapter} />
            : view === 'details' ? <IconButton icon={ArrowLeft} label="Open another link" onClick={leaveBook} />
              : <BookOpen className="ml-2 h-5 w-5 shrink-0 text-primary" />}
          title={view === 'reader' ? chapterTitle : view === 'details' && book ? book.title : 'Live Reader'}
          note={view === 'reader' ? `${progress}% · Chapter ${chapterIndex + 1} of ${chapters.length}` : undefined}
          progress={view === 'reader' ? progress : undefined}
        >
          {view === 'reader' && (
            <>
              <IconButton icon={List} label="Contents" active={panel === 'chapters'} onClick={() => togglePanel('chapters')} />
              {canReadAloud && (
                <IconButton icon={Volume2} label="Read aloud" active={listenOpen}
                  onClick={() => { if (listenOpen) reading.stop(); setListenOpen(!listenOpen); }} />
              )}
              <IconButton icon={Type} label="Reading settings" active={panel === 'settings'} onClick={() => togglePanel('settings')} />
              <IconButton icon={Maximize2} label="Hide the controls" onClick={() => { setPanel(null); setFullPage(true); }} />
            </>
          )}
          <IconButton icon={X} label="Close" onClick={onClose} />
        </ReaderHeader>
      )}

      {view === 'url' && (
        <div className="flex flex-1 overflow-y-auto p-5">
          <div className="m-auto w-full max-w-xl space-y-6 py-6 text-center">
            <div className="space-y-2">
              <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">Live Reader</h1>
              <p className="mx-auto max-w-md text-sm leading-relaxed text-muted-foreground">
                Read a web novel here without making an EPUB first. Paste the link of the book’s page.
              </p>
            </div>
            <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Globe className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
                <Input value={inputUrl} onChange={(e) => { setInputUrl(e.target.value); setError(null); }} autoFocus
                  inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  placeholder="Paste the book’s link" aria-label="Book link" className="h-12 rounded-xl bg-card pl-11 text-base" />
              </div>
              <Button type="submit" disabled={!inputUrl.trim()} className="h-12 rounded-xl px-6">Open book</Button>
            </form>
            {error && (
              <p role="alert" className="break-words rounded-xl border border-border bg-card p-4 text-left text-sm">
                <strong className="block text-primary">The book did not open</strong> {error}
              </p>
            )}
          </div>
        </div>
      )}

      {view === 'loading' && (
        <div role="status" className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">{status}</p>
          <Button variant="outline" size="sm" onClick={leaveBook}>Cancel</Button>
        </div>
      )}

      {view === 'details' && book && (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
            <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-4 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-6">
              {book.coverUrl && !coverFailed ? (
                <img src={book.coverUrl} alt="" onError={() => setCoverFailed(true)}
                  className="aspect-[2/3] w-full rounded-lg bg-muted object-cover" />
              ) : (
                <div className="flex aspect-[2/3] w-full items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                  <BookOpen className="h-8 w-8" />
                </div>
              )}
              <div className="space-y-3">
                <h1 className="break-words font-display text-xl font-bold sm:text-3xl">{book.title || 'Untitled'}</h1>
                <p className="text-sm text-muted-foreground">
                  {book.author && <>by {book.author} · </>}{chapters.length} {chapters.length === 1 ? 'chapter' : 'chapters'}{tocLoading ? ' · loading rest…' : ''}
                </p>
                <Button onClick={() => openChapter(Math.max(0, chapterIndex))}>
                  <BookOpen /> {chapterIndex > 0 ? `Continue chapter ${chapterIndex + 1}` : 'Start reading'}
                </Button>
                {book.description && (
                  <p className="hidden whitespace-pre-line break-words text-sm leading-relaxed sm:line-clamp-[10]">{book.description}</p>
                )}
              </div>
            </div>
            {book.description && (
              <p className="line-clamp-6 whitespace-pre-line break-words text-sm leading-relaxed sm:hidden">{book.description}</p>
            )}
            <section>
              <h2 className="mb-2 text-sm font-semibold">Chapters{tocLoading ? ' — loading rest…' : ''}</h2>
              <ChapterList items={chapters} current={chapterIndex} onPick={openChapter}
                className="max-h-[70vh] overflow-hidden rounded-xl border border-border bg-card" />
            </section>
          </div>
        </div>
      )}

      {view === 'reader' && (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {fullPage && <ExitFullPage onClick={() => setFullPage(false)} />}
          {panel === 'chapters' && (
            <ChapterDrawer items={chapters} current={chapterIndex} onPick={openChapter} onClose={() => setPanel(null)} />
          )}
          {panel === 'settings' && (
            <SettingsPanel prefs={prefs} setPrefs={setPrefs} onClose={() => setPanel(null)}>
              <label className="flex min-h-10 cursor-pointer items-center gap-3 text-sm">
                <input type="checkbox" checked={prefs.autoAdvance} onChange={(e) => setPrefs({ autoAdvance: e.target.checked })}
                  className="h-4 w-4 accent-primary" />
                Open the next chapter at the end
              </label>
            </SettingsPanel>
          )}
          <div ref={viewportRef} tabIndex={-1} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none">
            <article className="mx-auto max-w-3xl px-5 py-8 sm:px-8 sm:py-14"
              style={{ fontFamily: fontCss(prefs.font), fontSize: `${(16 * prefs.size) / 100}px`, lineHeight: prefs.lineHeight }}>
              <h1 className="mb-8 break-words text-[1.7em] font-bold leading-tight text-primary">{chapterTitle}</h1>
              {loadingChapter && (
                <p role="status" className="flex items-center gap-2 font-sans text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading chapter…
                </p>
              )}
              {chapterError && (
                <div role="alert" className="mb-6 space-y-3 rounded-xl border border-border bg-card p-4 font-sans text-sm">
                  <p className="break-words">{chapterError}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => openChapter(chapterIndex)}><RotateCcw /> Try again</Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href={chapters[chapterIndex]?.url} target="_blank" rel="noopener noreferrer"><ExternalLink /> Open on the site</a>
                    </Button>
                  </div>
                </div>
              )}
              <div className="reader-text">
                {blocks.map((block, i) => (
                  <div
                    key={i}
                    data-block={i}
                    onClick={(e) => {
                      // While listening, tapping a paragraph continues from there.
                      if (reading.status !== 'idle' && !(e.target as HTMLElement).closest('a')) reading.play(blocks, i);
                    }}
                    className={reading.status !== 'idle' && i === reading.index ? 'reader-speaking' : undefined}
                    dangerouslySetInnerHTML={{ __html: block.html }}
                  />
                ))}
              </div>
              {!loadingChapter && (
                <nav aria-label="Chapters" className="mt-10 space-y-3 border-t border-border pt-6 font-sans">
                  <div className="flex items-center justify-between gap-3">
                    <Button variant="outline" onClick={() => openChapter(chapterIndex - 1)} disabled={chapterIndex <= 0}>
                      <ChevronLeft /> Previous
                    </Button>
                    <Button onClick={() => openChapter(chapterIndex + 1)} disabled={!hasNext}>
                      Next chapter <ChevronRight />
                    </Button>
                  </div>
                  <p aria-live="polite" className="h-5 text-center text-xs text-muted-foreground">
                    {willAdvance ? 'Opening the next chapter… scroll up to stay here' : !hasNext ? 'This is the last chapter' : ''}
                  </p>
                </nav>
              )}
            </article>
          </div>
          {listenOpen && !fullPage && (
            <ListenBar {...reading} prefs={prefs} setPrefs={setPrefs} onToggle={toggleListening} onSkip={(step) => {
              if (reading.status === 'idle') toggleListening(); else reading.skip(step);
            }} onStop={reading.stop} onClose={() => { reading.stop(); setListenOpen(false); }} />
          )}
        </div>
      )}
    </ReaderShell>
  );
}
