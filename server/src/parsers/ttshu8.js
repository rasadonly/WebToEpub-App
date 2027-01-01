// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { fetchPagesComplete, retryTocPage, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- ttshu8 (m.ttshu8.com): the book page's range <select> enumerates
// /book/{id}_{n}/ pages of 50 chapters. Walk the ranges in order, always from
// the first one. Without the <select>, the list ends at a 404 or a page that
// adds nothing.
export async function tocTtshu8(startUrl) {
  const u = new URL(startUrl);
  const bookM = u.pathname.match(/^(\/book\/\d+)\/?(?:_\d+\/?)?$/);
  if (!bookM) return [];
  const bookPath = bookM[1];
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, /\.html$/)) {
      if (item.url.includes(bookPath + '/') && !byUrl.has(item.url)) { byUrl.set(item.url, item); added++; }
    }
    return added;
  };
  const first = await smartGetText(`${u.origin}${bookPath}/`);
  merge(first);
  const lastPage = Math.max(0, ...[...first.matchAll(new RegExp(`${bookPath}_(\\d+)/`, 'g'))].map((m) => Number(m[1])));
  if (lastPage > 1) {
    const pages = Array.from({ length: Math.min(lastPage, 400) - 1 }, (_, i) => i + 2);
    const htmls = await fetchPagesComplete(pages, 8, (n) =>
      smartGetText(`${u.origin}${bookPath}_${n}/`));
    htmls.forEach((h) => merge(h));
    return [...byUrl.values()];
  }
  for (let n = 2; n <= 60; n++) {
    const html = await retryTocPage(async () => {
      try {
        return await smartGetText(`${u.origin}${bookPath}_${n}/`);
      } catch (e) {
        if (!lastPage && e?.status === 404) return "";
        throw e;
      }
    }, 1); // 1: a page that stays broken is always an error
    if (!merge(html) && !lastPage) break;
  }
  return [...byUrl.values()];
}
