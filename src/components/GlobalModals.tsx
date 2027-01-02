import { useState, useEffect, lazy, Suspense } from 'react';
import { ChunkBoundary } from '@/components/ChunkBoundary';

const SupportedSites = lazy(() => import('@/components/SupportedSites').then(m => ({ default: m.SupportedSites })));
const AdminPanel = lazy(() => import('@/components/AdminPanel').then(m => ({ default: m.AdminPanel })));
const LibraryModal = lazy(() => import('@/components/LibraryModal').then(m => ({ default: m.LibraryModal })));
const EpubReaderModal = lazy(() => import('@/components/EpubReaderModal').then(m => ({ default: m.EpubReaderModal })));
const LiveReaderModal = lazy(() => import('@/components/LiveReaderModal').then(m => ({ default: m.LiveReaderModal })));
const ForumModal = lazy(() => import('@/components/ForumModal').then(m => ({ default: m.ForumModal })));

export function GlobalModals() {
  const [supportedOpen, setSupportedOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [epubReaderOpen, setEpubReaderOpen] = useState(false);
  const [epubFile, setEpubFile] = useState<File | undefined>(undefined);
  const [liveReaderOpen, setLiveReaderOpen] = useState(false);
  const [forumOpen, setForumOpen] = useState(false);
  const [forumEntry, setForumEntry] = useState<'list' | 'rankings' | 'requests'>('list');
  const [liveReaderUrl, setLiveReaderUrl] = useState('');

  useEffect(() => {
    const handleOpenModal = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === 'supported-sites') setSupportedOpen(true);
      else if (detail === 'admin') setAdminOpen(true);
      else if (detail === 'library') setLibraryOpen(true);
      else if (detail === 'epub-reader') { setEpubFile(undefined); setEpubReaderOpen(true); }
      else if (detail === 'forum') {
        setForumEntry('list');
        setForumOpen(true);
      } else if (detail === 'forum-rankings') {
        setForumEntry('rankings');
        setForumOpen(true);
      } else if (detail === 'forum-requests') {
        setForumEntry('requests');
        setForumOpen(true);
      }
      else if (detail === 'live-reader') {
        setLiveReaderUrl('');
        setLiveReaderOpen(true);
      }
    };
    // Read buttons on library/search cards hand over the fetched EPUB.
    const handleOpenBook = (e: Event) => {
      const file = (e as CustomEvent<{ file?: File }>).detail?.file;
      if (!file) return;
      setEpubFile(file);
      setEpubReaderOpen(true);
    };
    window.addEventListener('open-modal', handleOpenModal);
    window.addEventListener('open-epub-book', handleOpenBook);
    return () => {
      window.removeEventListener('open-modal', handleOpenModal);
      window.removeEventListener('open-epub-book', handleOpenBook);
    };
  }, []);

  // Shareable deep links: /#/rankings and /#/requests open the forum at the
  // right board (the static /rankings and /requests pages redirect here).
  useEffect(() => {
    const checkHash = () => {
      const h = window.location.hash;
      if (h === '#/rankings' || h.startsWith('#/rankings?')) {
        setForumEntry('rankings');
        setForumOpen(true);
      } else if (h === '#/requests' || h.startsWith('#/requests?')) {
        setForumEntry('requests');
        setForumOpen(true);
      }
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);
    return () => window.removeEventListener('hashchange', checkHash);
  }, []);

  return (
    <ChunkBoundary>
    <Suspense fallback={null}>
      {supportedOpen && <SupportedSites open={supportedOpen} onOpenChange={setSupportedOpen} hideTrigger />}
      {adminOpen && <AdminPanel open={adminOpen} onOpenChange={setAdminOpen} />}
      {libraryOpen && <LibraryModal open={libraryOpen} onClose={() => setLibraryOpen(false)} />}
      {epubReaderOpen && (
        <EpubReaderModal
          key={epubFile ? `${epubFile.name}-${epubFile.size}-${epubFile.lastModified}` : 'picker'}
          open={epubReaderOpen}
          initialFile={epubFile}
          onClose={() => { setEpubReaderOpen(false); setEpubFile(undefined); }}
        />
      )}
      {liveReaderOpen && <LiveReaderModal open={liveReaderOpen} url={liveReaderUrl} onClose={() => setLiveReaderOpen(false)} />}
      {forumOpen && (
        <ForumModal
          open={forumOpen}
          onClose={() => setForumOpen(false)}
          initialView={forumEntry === 'rankings' ? 'rankings' : forumEntry === 'requests' ? 'requests' : 'list'}
        />
      )}
    </Suspense>
    </ChunkBoundary>
  );
}
