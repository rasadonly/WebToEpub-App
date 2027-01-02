import { useState, useEffect, lazy, Suspense, type ReactNode } from 'react';
import { ChunkBoundary } from '@/components/ChunkBoundary';
import type { LibraryBookLoad } from '@/utils/readLibraryBook';

const loadSupported = () => import('@/components/SupportedSites').then(m => ({ default: m.SupportedSites }));
const loadAdmin = () => import('@/components/AdminPanel').then(m => ({ default: m.AdminPanel }));
const loadLibrary = () => import('@/components/LibraryModal').then(m => ({ default: m.LibraryModal }));
const loadEpubReader = () => import('@/components/EpubReaderModal').then(m => ({ default: m.EpubReaderModal }));
const loadLiveReader = () => import('@/components/LiveReaderModal').then(m => ({ default: m.LiveReaderModal }));
const loadForum = () => import('@/components/ForumModal').then(m => ({ default: m.ForumModal }));

const SupportedSites = lazy(loadSupported);
const AdminPanel = lazy(loadAdmin);
const LibraryModal = lazy(loadLibrary);
const EpubReaderModal = lazy(loadEpubReader);
const LiveReaderModal = lazy(loadLiveReader);
const ForumModal = lazy(loadForum);

/** Instant shell while a modal chunk loads — never a blank page, and one
 *  modal loading must never unmount another (the old single shared
 *  Suspense fallback={null} closed the Library when Read EPUB opened). */
function ModalShell({ label }: { label: string }) {
  return (
    <div role="status" aria-label={`Loading ${label}`}
      className="fixed inset-0 z-[110] flex flex-col items-center justify-center gap-3 bg-background">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      <p className="text-sm text-muted-foreground">Opening {label}…</p>
    </div>
  );
}

function Lazy({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ChunkBoundary>
      <Suspense fallback={<ModalShell label={label} />}>{children}</Suspense>
    </ChunkBoundary>
  );
}

export function GlobalModals() {
  const [supportedOpen, setSupportedOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [epubReaderOpen, setEpubReaderOpen] = useState(false);
  const [epubFile, setEpubFile] = useState<File | undefined>(undefined);
  const [epubLoad, setEpubLoad] = useState<LibraryBookLoad | undefined>(undefined);
  const [liveReaderOpen, setLiveReaderOpen] = useState(false);
  const [forumOpen, setForumOpen] = useState(false);
  const [forumEntry, setForumEntry] = useState<'list' | 'rankings' | 'requests'>('list');
  const [liveReaderUrl, setLiveReaderUrl] = useState('');

  useEffect(() => {
    const handleOpenModal = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === 'supported-sites') setSupportedOpen(true);
      else if (detail === 'admin') setAdminOpen(true);
      else if (detail === 'library') { setLibraryOpen(true); void loadEpubReader().catch(() => {}); }
      else if (detail === 'epub-reader') { setEpubFile(undefined); setEpubLoad(undefined); setEpubReaderOpen(true); }
      else if (detail === 'forum') { setForumEntry('list'); setForumOpen(true); }
      else if (detail === 'forum-rankings') { setForumEntry('rankings'); setForumOpen(true); }
      else if (detail === 'forum-requests') { setForumEntry('requests'); setForumOpen(true); }
      else if (detail === 'live-reader') { setLiveReaderUrl(''); setLiveReaderOpen(true); }
    };
    // Hover/touch on a nav button warms its chunk before the click lands.
    const handlePreload = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === 'library') void loadLibrary().catch(() => {});
      else if (detail === 'epub-reader') void loadEpubReader().catch(() => {});
      else if (detail === 'forum') void loadForum().catch(() => {});
    };
    // Read buttons hand over a loader: reader opens instantly and the
    // EPUB downloads inside it with progress (never behind the card).
    const handleOpenBook = (e: Event) => {
      const detail = (e as CustomEvent<LibraryBookLoad & { file?: File }>).detail;
      if (detail?.load) { setEpubFile(undefined); setEpubLoad(detail); setEpubReaderOpen(true); }
      else if (detail?.file) { setEpubLoad(undefined); setEpubFile(detail.file); setEpubReaderOpen(true); }
    };
    window.addEventListener('open-modal', handleOpenModal);
    window.addEventListener('preload-modal', handlePreload);
    window.addEventListener('open-epub-book', handleOpenBook);
    return () => {
      window.removeEventListener('open-modal', handleOpenModal);
      window.removeEventListener('preload-modal', handlePreload);
      window.removeEventListener('open-epub-book', handleOpenBook);
    };
  }, []);

  useEffect(() => {
    const checkHash = () => {
      const h = window.location.hash;
      if (h === '#/rankings' || h.startsWith('#/rankings?')) { setForumEntry('rankings'); setForumOpen(true); }
      else if (h === '#/requests' || h.startsWith('#/requests?')) { setForumEntry('requests'); setForumOpen(true); }
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);
    return () => window.removeEventListener('hashchange', checkHash);
  }, []);

  return (
    <>
      {supportedOpen && <Lazy label="Site Status"><SupportedSites open={supportedOpen} onOpenChange={setSupportedOpen} hideTrigger /></Lazy>}
      {adminOpen && <Lazy label="Admin"><AdminPanel open={adminOpen} onOpenChange={setAdminOpen} /></Lazy>}
      {libraryOpen && <Lazy label="Library"><LibraryModal open={libraryOpen} onClose={() => setLibraryOpen(false)} /></Lazy>}
      {epubReaderOpen && (
        <Lazy label={epubLoad?.title || 'EPUB Reader'}>
          <EpubReaderModal
            key={epubLoad ? `load-${epubLoad.title}` : epubFile ? `${epubFile.name}-${epubFile.size}-${epubFile.lastModified}` : 'picker'}
            open={epubReaderOpen}
            initialFile={epubFile}
            initialLoad={epubLoad}
            onClose={() => { setEpubReaderOpen(false); setEpubFile(undefined); setEpubLoad(undefined); }}
          />
        </Lazy>
      )}
      {liveReaderOpen && <Lazy label="Live Reader"><LiveReaderModal open={liveReaderOpen} url={liveReaderUrl} onClose={() => setLiveReaderOpen(false)} /></Lazy>}
      {forumOpen && (
        <Lazy label="Forum">
          <ForumModal open={forumOpen} onClose={() => setForumOpen(false)}
            initialView={forumEntry === 'rankings' ? 'rankings' : forumEntry === 'requests' ? 'requests' : 'list'} />
        </Lazy>
      )}
    </>
  );
}
