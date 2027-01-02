import { libraryDownloadHF, type LibraryBook } from '@/utils/webtoepub/bridge';

/**
 * Fetch a library EPUB and hand it to the EPUB reader (GlobalModals listens
 * for `open-epub-book`). The book is downloaded whole first — the reader
 * needs the complete file — so callers show progress while this runs.
 */
export async function openLibraryBookInReader(
  book: LibraryBook,
  onProgress?: (pct: number) => void,
): Promise<void> {
  const blob = await libraryDownloadHF(book.handle, onProgress);
  const name = `${(book.title || 'book').replace(/[\\/:*?"<>|]+/g, '').replace(/\.epub$/i, '').trim() || 'book'}.epub`;
  const file = new File([blob], name, { type: 'application/epub+zip' });
  window.dispatchEvent(new CustomEvent('open-epub-book', { detail: { file } }));
}
