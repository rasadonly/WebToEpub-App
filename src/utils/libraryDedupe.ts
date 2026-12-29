// Community Library display dedupe.
//
// Duplicate copies are kept in storage on purpose (owner's choice,
// 29 Dec 2026) — only the DISPLAYED copy per title matters, and it must
// be the biggest / most-chapters one. New uploads record their chapter
// count in the filename (-ch<N> marker, 29 Dec 2026) and the index
// carries the path, so counts survive with no extra metadata store.
// When both copies being compared carry a count, chapters win over
// bytes (an image-heavy copy can outweigh a longer text-only one).
// Older copies have no marker: size stays their chapters proxy. Date
// only breaks ties.
//
// The old logic sorted newest-first and kept the first copy per title,
// so a fresh 95-chapter conversion hid an older 3,282-chapter copy.

export interface DedupableBook {
  id: string;
  title: string;
  size?: number;
  uploadedAt?: string;
  chapters?: number;
}

/** True when `a` should be displayed instead of `b` for the same title. */
export function isBetterLibraryCopy(a: DedupableBook, b: DedupableBook): boolean {
  if (typeof a.chapters === 'number' && typeof b.chapters === 'number' && a.chapters !== b.chapters) {
    return a.chapters > b.chapters;
  }
  const sizeDiff = (a.size || 0) - (b.size || 0);
  if (sizeDiff !== 0) return sizeDiff > 0;
  return (a.uploadedAt || '') > (b.uploadedAt || '');
}

/**
 * One displayed copy per title: the biggest / most-chapters one.
 * Winners keep the library's newest-first list order.
 */
export function dedupeLibraryBooks<T extends DedupableBook>(books: T[]): T[] {
  const best = new Map<string, T>();
  for (const book of books) {
    // Non-Latin titles (e.g. Chinese/Korean) normalize to an empty string;
    // keep them under their unique path instead of silently dropping them.
    const key = book.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') || book.id;
    const current = best.get(key);
    if (!current || isBetterLibraryCopy(book, current)) best.set(key, book);
  }
  return Array.from(best.values()).sort(
    (a, b) => (b.uploadedAt || '').localeCompare(a.uploadedAt || '') || (b.size || 0) - (a.size || 0)
  );
}

/** Chapter count recorded in a library filename (-ch<N> marker), if any. */
export function chaptersFromLibraryPath(path: string): number | undefined {
  const m = String(path || '').match(/-ch(\d+)-[a-z0-9]{6}\.epub(\.txt)?$/i);
  const n = m ? Number(m[1]) : 0;
  return n > 0 ? n : undefined;
}
