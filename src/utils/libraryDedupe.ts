// Community Library display dedupe.
//
// Duplicate copies are kept in storage on purpose (owner's choice,
// 29 Dec 2026) — only the DISPLAYED copy per title matters, and it must
// be the biggest / most-chapters one. The library index carries only
// path + size (no chapter counts for the ~56k stored copies), so size is
// the chapters proxy: more chapters = a bigger EPUB in practice. If a
// copy ever carries a real chapter count and both copies being compared
// have one, chapters win over bytes (an image-heavy copy can outweigh a
// longer text-only one). Date only breaks ties.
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
