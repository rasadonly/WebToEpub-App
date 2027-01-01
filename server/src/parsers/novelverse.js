// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { fetchPagesComplete, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- NovelVerseTranslations (novelversetranslations.com): the series page
// paginates its own list at 20/page via ?lcp_page0={N} (List Category Posts).
export async function tocNovelVerseTranslations(startUrl) {
  const u = new URL(startUrl);
  const base = `${u.origin}${u.pathname}`;
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, /-chapter-\d+\/?$/)) {
      if (!byUrl.has(item.url)) { byUrl.set(item.url, item); added++; }
    }
    return added;
  };
  const first = await smartGetText(base);
  merge(first);
  let pages = 1;
  for (const m of first.matchAll(/lcp_page0=(\d+)/g)) pages = Math.max(pages, parseInt(m[1], 10));
  const pageNums = Array.from({ length: Math.min(pages, 60) - 1 }, (_, i) => i + 2);
  const htmls = await fetchPagesComplete(pageNums, 8, (p) => smartGetText(`${base}?lcp_page0=${p}`));
  htmls.forEach((h) => merge(h));
  const num = (x) => parseInt(x.url.match(/-chapter-(\d+)\/?$/)?.[1] || '0', 10);
  return [...byUrl.values()].sort((a, b) => num(a) - num(b));
}
