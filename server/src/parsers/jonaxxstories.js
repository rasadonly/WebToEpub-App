// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { fetchPagesComplete, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- JonaxxStories (jonaxxstories.com): a book's landing page carries no
// full chapter list; the chapters are dated WP posts filed under
// /category/{book-slug}/ (10 per archive page, newest-first).
export async function tocJonaxxStories(startUrl) {
  const u = new URL(startUrl);
  const bookSlug = u.pathname.split('/').filter(Boolean).pop();
  if (!bookSlug) return [];
  const postRe = new RegExp(`/\\d{4}/\\d{2}/\\d{2}/${bookSlug}-`);
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, postRe)) {
      const clean = item.url.split('#')[0];
      if (!byUrl.has(clean)) { byUrl.set(clean, { ...item, url: clean }); added++; }
    }
    return added;
  };
  const first = await smartGetText(`${u.origin}/category/${bookSlug}/`);
  merge(first);
  let pages = 1;
  for (const m of first.matchAll(new RegExp(`/category/${bookSlug}/page/(\\d+)`, 'g'))) pages = Math.max(pages, parseInt(m[1], 10));
  const pageNums = Array.from({ length: Math.min(pages, 60) - 1 }, (_, i) => i + 2);
  const htmls = await fetchPagesComplete(pageNums, 8, (p) => smartGetText(`${u.origin}/category/${bookSlug}/page/${p}/`));
  htmls.forEach((h) => merge(h));
  const num = (x) => {
    const k = x.url.match(/-kabanata-(\d+)/);
    if (k) return parseInt(k[1], 10);
    if (/wakas|epilog/i.test(x.url)) return Number.MAX_SAFE_INTEGER; // "Wakas" = finale
    return 0; // prologue/special posts sort first, in path order among themselves
  };
  return [...byUrl.values()].sort((a, b) => num(a) - num(b) || a.url.localeCompare(b.url));
}
