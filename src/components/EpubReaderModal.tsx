import { useCallback, useEffect, useRef, useState } from 'react';
import ePub, { type Book, type Rendition, type NavItem } from 'epubjs';
import { BookOpen, ChevronLeft, ChevronRight, List, Loader2, Maximize2, Type, Upload, Volume2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ChapterDrawer, ExitFullPage, IconButton, ListenBar, ReaderHeader, ReaderShell, SettingsPanel, type ChapterItem } from '@/components/reader/parts';
import { fontCss, useReaderPrefs, type ViewMode } from '@/components/reader/prefs';
import { canReadAloud, useReadAloud } from '@/components/reader/useReadAloud';
import { applyReaderDocumentTheme } from '@/utils/epubReaderTheme';
import { trackLibraryReaderEvent } from '@/utils/backend';
import type { LibraryBookLoad } from '@/utils/readLibraryBook';

interface EpubReaderModalProps {
  open: boolean;
  onClose: () => void;
  /** A library book handed over by a Read button; opened on mount.
   *  Counted as a live-reader viewer (library host, 200-unique goal);
   *  a file the user picks/drops themselves is never counted. */
  initialFile?: File;
  /** Library book still downloading: reader is already open showing
   *  progress; the file is fetched here, never behind the card button. */
  initialLoad?: LibraryBookLoad;
}

interface Place {
  cfi?: string;
  href?: string;
  index?: number;
  displayed?: { page: number; total: number };
}

interface TocEntry extends ChapterItem {
  /** The address to open, and the file it is in. */
  target: string;
  file: string;
}

interface Paragraph {
  text: string;
  el: Element;
}

const TEXT_BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, div';

/** The sections currently on screen; missing in some epub.js managers. */
function shownContents(r: Rendition | null): { document?: Document }[] {
  return (r as unknown as { getContents?: () => { document?: Document }[] } | null)?.getContents?.() || [];
}

function paragraphsOnScreen(r: Rendition | null): Paragraph[] {
  return shownContents(r).flatMap(({ document: doc }) => {
    // Only the innermost blocks, or a box and its paragraphs would both be read.
    const nodes = Array.from(doc?.querySelectorAll(TEXT_BLOCKS) || []).filter((n) => !n.querySelector(TEXT_BLOCKS));
    return nodes
      .map((el) => ({ el, text: (el.textContent || '').replace(/\s+/g, ' ').trim() }))
      .filter((p) => p.text);
  });
}

/** Contents entries as one list. Their addresses are relative to the contents
 *  page, but epub.js opens (and reports) addresses relative to the book. */
function flattenToc(book: Book, items: NavItem[], depth = 0): TocEntry[] {
  return items.flatMap((item, i) => {
    const [path, hash] = (item.href || '').split('#');
    const file = (path && (book.spine as unknown as { get(h: string): { href?: string } | null }).get(path)?.href) || path;
    return [
      { key: `${depth}-${i}-${item.href}`, label: item.label?.trim() || 'Untitled', depth, file, target: hash ? `${file}#${hash}` : file },
      ...flattenToc(book, item.subitems || [], depth + 1),
    ];
  });
}

export function EpubReaderModal({ open, onClose, initialFile, initialLoad }: EpubReaderModalProps) {
  const [prefs, setPrefs] = useReaderPrefs();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const viewerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bookRef = useRef<Book | null>(null);
  const renditionRef = useRef<Rendition | null>(null);
  const placeRef = useRef<string | undefined>(undefined);
  const openRequest = useRef(0);
  // Library Read-EPUB tracking: true only for the handed-over library
  // book; sections already counted as chapter views this open, and
  // the contents files (cover/nav sections are not chapters).
  const libraryBookRef = useRef(false);
  const libraryOpenCountedRef = useRef(false);
  const pendingChaptersRef = useRef(0);
  const countedSectionsRef = useRef<Set<string>>(new Set());
  const tocFilesRef = useRef<Set<string>>(new Set());

  const [loading, setLoading] = useState(Boolean(initialLoad || initialFile));
  const [downloadPct, setDownloadPct] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bookLoaded, setBookLoaded] = useState(false);
  const [title, setTitle] = useState('');
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [file, setFile] = useState('');
  const [progress, setProgress] = useState(0);
  const [panel, setPanel] = useState<'chapters' | 'settings' | null>(null);
  const [listenOpen, setListenOpen] = useState(false);
  const [fullPage, setFullPage] = useState(false);

  const chapter = toc.findIndex((t) => t.file === file);

  const reading = useReadAloud<Paragraph>({
    prefs,
    onSpeak: ({ el }) => {
      clearHighlight();
      el.classList.add('tts-current');
      // Scrolling also makes epub.js load the next section when it is close.
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    onEnd: async (last) => {
      // More sections are usually loaded by now; go on after the last one read.
      const after = () => {
        const items = paragraphsOnScreen(renditionRef.current);
        const index = items.findIndex((p) => p.el === last?.el) + 1;
        return index > 0 && index < items.length ? { items, index } : null;
      };
      // Otherwise scroll on until it appears; a slow phone can need a few seconds.
      for (let tries = 0; tries < 8; tries++) {
        const more = after();
        if (more) return more;
        // Stopped, or another book was opened, while waiting.
        if (!last?.el.ownerDocument.defaultView || readingRef.current.statusRef.current === 'idle') return null;
        await renditionRef.current?.next();
        await new Promise((r) => setTimeout(r, 400));
      }
      return after();
    },
    onStop: clearHighlight,
    onError: setError,
  });
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const { stop } = reading;

  function clearHighlight() {
    for (const { document: doc } of shownContents(renditionRef.current)) {
      doc?.querySelectorAll('.tts-current').forEach((el) => el.classList.remove('tts-current'));
    }
  }

  const freeBook = useCallback(() => {
    try { renditionRef.current?.destroy(); } catch { /* already gone */ }
    try { bookRef.current?.destroy(); } catch { /* already gone */ }
    renditionRef.current = null;
    bookRef.current = null;
  }, []);

  // The parent removes the reader when it closes, so everything is freed here.
  useEffect(() => () => {
    openRequest.current++;
    freeBook();
  }, [freeBook]);

  const paint = useCallback((doc: Document) => {
    const { theme, font, lineHeight, viewMode } = prefsRef.current;
    applyReaderDocumentTheme(doc, theme, { fontCss: fontCss(font), lineHeight, scroll: viewMode === 'scroll' });
  }, []);

  const onKeyRef = useRef<(key: string) => void>(() => {});

  const render = useCallback(async (book: Book, mode: ViewMode, place?: string) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    try { renditionRef.current?.destroy(); } catch { /* already gone */ }
    viewer.innerHTML = '';

    const rendition = book.renderTo(viewer, {
      width: '100%',
      height: '100%',
      allowScriptedContent: false,
      ...(mode === 'scroll'
        // The continuous manager loads the next section as the end comes near.
        ? { flow: 'scrolled', manager: 'continuous' }
        : { flow: 'paginated', manager: 'default', spread: mode === 'double' ? 'always' : 'none', minSpreadWidth: 0 }),
    } as Parameters<Book['renderTo']>[1]);
    renditionRef.current = rendition;

    rendition.hooks.content.register(({ document: doc }: { document: Document }) => {
      paint(doc);
      // While listening, tapping a paragraph continues from there.
      doc.addEventListener('click', (e) => {
        const target = e.target as Element | null;
        if (readingRef.current.statusRef.current === 'idle' || target?.closest?.('a')) return;
        const el = target?.closest?.(TEXT_BLOCKS);
        const items = paragraphsOnScreen(rendition);
        const index = items.findIndex((p) => p.el === el);
        if (index >= 0) readingRef.current.play(items, index);
      });
      // Keys and swipes inside the page never reach the window around it.
      doc.addEventListener('keydown', (e) => {
        if (!e.ctrlKey && !e.metaKey && !e.altKey) onKeyRef.current(e.key);
      });
      if (mode !== 'scroll') {
        let start: Touch | null = null;
        doc.addEventListener('touchstart', (e) => { start = e.touches.length === 1 ? e.touches[0] : null; }, { passive: true });
        doc.addEventListener('touchend', (e) => {
          const end = e.changedTouches[0];
          if (!start || !end || doc.getSelection()?.toString()) return;
          const dx = end.screenX - start.screenX;
          if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(end.screenY - start.screenY)) {
            if (dx < 0) void rendition.next();
            else void rendition.prev();
          }
        }, { passive: true });
      }
    });
    rendition.themes.fontSize(`${prefsRef.current.size}%`);

    rendition.on('relocated', ({ start, atEnd }: { start?: Place; atEnd?: boolean }) => {
      if (!start) return;
      // Library book: one chapter view per contents section reached
      // (relocated fires per page; the set dedupes). Books with no
      // contents list count spine sections instead.
      if (libraryBookRef.current && start.href) {
        const tocFiles = tocFilesRef.current;
        if ((!tocFiles.size || tocFiles.has(start.href)) && !countedSectionsRef.current.has(start.href)) {
          countedSectionsRef.current.add(start.href);
          // The first section relocates during render, before the
          // open is counted; hold it and flush on successful open.
          if (libraryOpenCountedRef.current) trackLibraryReaderEvent('chapter');
          else pendingChaptersRef.current += 1;
        }
      }
      placeRef.current = start.cfi || start.href;
      setFile(start.href || '');
      const sections = (book.spine as unknown as { length: number }).length || 1;
      const { page = 1, total = 1 } = start.displayed || {};
      const done = ((start.index || 0) + (page - 1) / Math.max(1, total)) / sections;
      setProgress(atEnd ? 100 : Math.min(99, Math.round(done * 100)));
    });

    await rendition.display(place);
  }, [paint]);

  const openFile = async (picked: File, fromLibrary = false) => {
    const id = ++openRequest.current;
    const current = () => id === openRequest.current;
    libraryBookRef.current = fromLibrary;
    libraryOpenCountedRef.current = false;
    pendingChaptersRef.current = 0;
    countedSectionsRef.current = new Set();
    tocFilesRef.current = new Set();
    stop();
    setError(null);
    setPanel(null);
    setFullPage(false);
    setListenOpen(false);
    freeBook();
    setBookLoaded(false);
    if (!/\.epub$/i.test(picked.name)) {
      setLoading(false);
      setError('That is not an EPUB file. Choose a file whose name ends in .epub.');
      return;
    }
    setLoading(true);
    try {
      const data = await picked.arrayBuffer();
      if (!current()) return;
      const book = ePub();
      bookRef.current = book;
      // book.ready never settles when a file is broken; open() does.
      await book.open(data, 'binary');
      await book.ready;
      const meta = await book.loaded.metadata;
      const nav = await book.loaded.navigation;
      if (!current()) return;
      setTitle(meta?.title || picked.name);
      const entries = flattenToc(book, nav?.toc || []);
      tocFilesRef.current = new Set(entries.map((t) => t.file).filter(Boolean));
      setToc(entries);
      setProgress(0);
      setFile('');
      placeRef.current = undefined;
      await render(book, prefsRef.current.viewMode);
      if (current()) {
        setBookLoaded(true);
        // Counted only once the library book is actually on screen.
        if (fromLibrary) {
          libraryOpenCountedRef.current = true;
          trackLibraryReaderEvent('open');
          while (pendingChaptersRef.current > 0) {
            pendingChaptersRef.current -= 1;
            trackLibraryReaderEvent('chapter');
          }
        }
      }
    } catch {
      if (!current()) return;
      freeBook();
      setError('This file could not be opened. It may be damaged or copy-protected.');
    } finally {
      if (current()) setLoading(false);
    }
  };

  const openedInitial = useRef(false);
  const startInitialLoad = useCallback(() => {
    if (!initialLoad) return;
    setLoadError(null);
    setLoading(true);
    setDownloadPct(0);
    initialLoad.load((pct) => setDownloadPct(pct))
      .then((file) => openFile(file, true))
      .catch((e) => {
        setLoading(false);
        setLoadError(e instanceof Error ? e.message : 'The book could not be downloaded.');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLoad]);
  useEffect(() => {
    if (openedInitial.current) return;
    if (initialLoad) { openedInitial.current = true; startInitialLoad(); }
    else if (initialFile) { openedInitial.current = true; void openFile(initialFile, true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile, initialLoad]);

  // Colours, font and spacing change on the open page straight away.
  const { theme, font, size, lineHeight, viewMode } = prefs;
  useEffect(() => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    rendition.themes.fontSize(`${size}%`);
    shownContents(rendition).forEach(({ document: doc }) => { if (doc) paint(doc); });
  }, [theme, font, size, lineHeight, paint]);

  const changeViewMode = (mode: ViewMode) => {
    if (mode === viewMode) return;
    // Reading aloud follows the text down the page, so it needs scrolling.
    if (mode !== 'scroll') {
      stop();
      setListenOpen(false);
    }
    setPrefs({ viewMode: mode });
  };

  const shownMode = useRef(viewMode);
  useEffect(() => {
    if (shownMode.current === viewMode) return;
    shownMode.current = viewMode;
    if (bookLoaded && bookRef.current) {
      render(bookRef.current, viewMode, placeRef.current).catch(() => setError('This page could not be shown.'));
    }
  }, [viewMode, bookLoaded, render]);

  // Hiding the bars changes the page height; turned pages must be laid out again.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !bookLoaded || viewMode === 'scroll') return;
    let last = `${viewer.clientWidth}x${viewer.clientHeight}`;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const now = `${viewer.clientWidth}x${viewer.clientHeight}`;
        if (now === last) return;
        last = now;
        try { renditionRef.current?.resize(viewer.clientWidth, viewer.clientHeight); } catch { /* not laid out yet */ }
      }, 120);
    });
    observer.observe(viewer);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [bookLoaded, viewMode]);

  const toggleListening = () => {
    if (reading.status === 'playing') return reading.pause();
    if (reading.status === 'paused') return reading.resume();
    const items = paragraphsOnScreen(renditionRef.current);
    if (!items.length) return setError('There is no text to read on this page.');
    setError(null);
    // Start at the first paragraph on screen. Each one sits inside a frame, so
    // the frame's own position is added.
    const top = viewerRef.current?.getBoundingClientRect().top ?? 0;
    const onScreen = items.findIndex(({ el }) => {
      const frame = el.ownerDocument.defaultView?.frameElement?.getBoundingClientRect().top ?? 0;
      return frame + el.getBoundingClientRect().bottom > top + 24;
    });
    reading.play(items, onScreen);
  };

  const toggleListenBar = () => {
    if (listenOpen) stop();
    else changeViewMode('scroll');
    setListenOpen(!listenOpen);
  };

  const onKey = (key: string) => {
    if (key === 'Escape') {
      if (panel) setPanel(null);
      else if (fullPage) setFullPage(false);
      else onClose();
    } else if (key === 'ArrowRight') void renditionRef.current?.next();
    else if (key === 'ArrowLeft') void renditionRef.current?.prev();
  };
  onKeyRef.current = onKey;

  if (!open) return null;

  const chooseFile = () => fileInputRef.current?.click();
  const togglePanel = (name: 'chapters' | 'settings') => setPanel((p) => (p === name ? null : name));
  const note = [`${progress}%`, chapter >= 0 ? toc[chapter].label : ''].filter(Boolean).join(' · ');

  return (
    <ReaderShell label="EPUB Reader" theme={theme} onKey={onKey} onDropFile={(f) => void openFile(f)}>
      <input ref={fileInputRef} type="file" accept=".epub,application/epub+zip" className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = ''; // so the same file can be chosen again
          if (picked) void openFile(picked);
        }} />

      {!(fullPage && bookLoaded) && (
        <ReaderHeader
          lead={<BookOpen className="ml-1 hidden h-5 w-5 shrink-0 text-primary sm:block" />}
          title={bookLoaded ? title : 'EPUB Reader'}
          note={bookLoaded ? note : undefined}
          progress={bookLoaded ? progress : undefined}
        >
          {bookLoaded && (
            <>
              <IconButton icon={List} label="Contents" active={panel === 'chapters'} onClick={() => togglePanel('chapters')} />
              {canReadAloud && <IconButton icon={Volume2} label="Read aloud" active={listenOpen} onClick={toggleListenBar} />}
              <IconButton icon={Type} label="Reading settings" active={panel === 'settings'} onClick={() => togglePanel('settings')} />
              <IconButton icon={Maximize2} label="Hide the controls" onClick={() => { setPanel(null); setFullPage(true); }} />
            </>
          )}
          <IconButton icon={X} label="Close" onClick={onClose} />
        </ReaderHeader>
      )}

      <div className="epub-reader-viewer relative min-h-0 flex-1 overflow-hidden" data-reader-theme={theme}>
        {/* Always here, so epub.js has somewhere to draw before a book is open. */}
        <div ref={viewerRef} className={`mx-auto h-full ${viewMode === 'single' ? 'max-w-3xl' : viewMode === 'double' ? 'max-w-6xl' : ''}`} />

        {bookLoaded && fullPage && <ExitFullPage onClick={() => setFullPage(false)} />}
        {bookLoaded && panel === 'chapters' && (
          <ChapterDrawer items={toc} current={chapter} onClose={() => setPanel(null)}
            onPick={(i) => {
              stop();
              setPanel(null);
              renditionRef.current?.display(toc[i].target)
                .catch(() => renditionRef.current?.display(toc[i].file))
                .catch(() => setError('This chapter could not be opened.'));
            }} />
        )}
        {bookLoaded && panel === 'settings' && (
          <SettingsPanel prefs={prefs} setPrefs={setPrefs} onViewMode={changeViewMode} onClose={() => setPanel(null)}>
            <Button variant="outline" className="w-full" onClick={chooseFile}><Upload /> Open another EPUB</Button>
          </SettingsPanel>
        )}

        {!bookLoaded && (
          <div className="absolute inset-0 flex overflow-y-auto bg-background p-5">
            {loading ? (
              <div role="status" className="m-auto w-full max-w-sm space-y-3 text-center">
                <p className="flex items-center justify-center gap-2 text-sm font-medium">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                  {initialLoad ? `Opening ${initialLoad.title}` : 'Opening the book…'}
                </p>
                {initialLoad && (
                  <>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary transition-all duration-300"
                        style={{ width: `${Math.max(downloadPct, 3)}%` }} />
                    </div>
                    <p className="text-xs tabular-nums text-muted-foreground">
                      {downloadPct > 0 ? `Downloading ${downloadPct}%` : 'Downloading…'}
                    </p>
                  </>
                )}
              </div>
            ) : loadError ? (
              <div className="m-auto w-full max-w-sm space-y-4 text-center">
                <p role="alert" className="rounded-xl border border-border bg-card p-4 text-sm">
                  Could not open {initialLoad?.title || 'the book'}. {loadError}
                </p>
                <div className="flex justify-center gap-2">
                  <Button onClick={startInitialLoad}>Try again</Button>
                  <Button variant="outline" onClick={onClose}>Close</Button>
                </div>
              </div>
            ) : (
              <div className="m-auto w-full max-w-xl space-y-6 py-6 text-center">
                <div className="space-y-2">
                  <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">EPUB Reader</h1>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Read an EPUB from this device. The file stays with you; it is not uploaded.
                  </p>
                </div>
                <div className="space-y-3 rounded-2xl border-2 border-dashed border-border bg-card px-4 py-10">
                  <Button onClick={chooseFile} className="h-12 rounded-xl px-6"><Upload /> Choose EPUB file</Button>
                  <p className="hidden text-xs text-muted-foreground sm:block">or drop a file anywhere here</p>
                </div>
                {error && <p role="alert" className="rounded-xl border border-border bg-card p-4 text-sm">{error}</p>}
              </div>
            )}
          </div>
        )}

        {bookLoaded && error && (
          <p role="alert" className="absolute bottom-4 left-1/2 z-10 flex max-w-[90%] -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-card py-1 pl-4 pr-1 text-sm shadow-lg">
            {error} <IconButton icon={X} label="Dismiss" onClick={() => setError(null)} />
          </p>
        )}
      </div>

      {bookLoaded && viewMode !== 'scroll' && !fullPage && (
        <nav aria-label="Pages" className="flex shrink-0 items-center justify-between border-t border-border bg-card px-2 py-1 sm:px-4">
          <Button variant="ghost" onClick={() => void renditionRef.current?.prev()}><ChevronLeft /> Previous page</Button>
          <Button variant="ghost" onClick={() => void renditionRef.current?.next()}>Next page <ChevronRight /></Button>
        </nav>
      )}
      {bookLoaded && listenOpen && !fullPage && (
        <ListenBar {...reading} prefs={prefs} setPrefs={setPrefs} onToggle={toggleListening} onSkip={(step) => {
          if (reading.status === 'idle') toggleListening(); else reading.skip(step);
        }} onStop={stop} onClose={toggleListenBar} />
      )}
    </ReaderShell>
  );
}
