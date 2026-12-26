// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { retryTocPage, smartGetText } from "../fetch/http.js";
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
  for (let p = 2; p <= Math.min(pages, 60); p++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${base}?lcp_page0=${p}`), byUrl.size);
    if (!html) break;
    if (!merge(html)) break;
  }
  const num = (x) => parseInt(x.url.match(/-chapter-(\d+)\/?$/)?.[1] || '0', 10);
  return [...byUrl.values()].sort((a, b) => num(a) - num(b));
}
