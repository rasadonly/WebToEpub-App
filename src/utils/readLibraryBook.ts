import { libraryDownloadHF, type LibraryBook } from '@/utils/webtoepub/bridge';

/**
 * Open the reader INSTANTLY, then download inside it with progress.
 * Previously the whole EPUB (8-14 MB) downloaded behind the card button
 * and only then did the reader chunk load — the shared Suspense fallback
 * blanked the library, so it looked like the page closed and nothing opened.
 */
export interface LibraryBookLoad {
  title: string;
  load: (onProgress: (pct: number) => void) => Promise<File>;
}

export function openLibraryBookInReader(book: LibraryBook): void {
  const name = `${(book.title || 'book').replace(/[\\/:*?"<>|]+/g, '').replace(/\.epub$/i, '').trim() || 'book'}.epub`;
  const detail: LibraryBookLoad = {
    title: book.title || 'Book',
    load: async (onProgress) => {
      const blob = await libraryDownloadHF(book.handle, onProgress);
      return new File([blob], name, { type: 'application/epub+zip' });
    },
  };
  window.dispatchEvent(new CustomEvent('open-epub-book', { detail }));
}

/** Warm the reader chunk while the user is looking at the library. */
export function preloadEpubReader(): void {
  void import('@/components/EpubReaderModal').catch(() => {});
}
