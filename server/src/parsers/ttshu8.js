// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText, tocPaginated } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- ttshu8 (m.ttshu8.com): the book page's range <select> enumerates
// /book/{id}_{n}/ pages of 50 chapters. Walk the ranges in order, always from
// the first one. Without the <select>, the list ends at a 404 or a page that
// adds nothing.
export async function tocTtshu8(startUrl, ctx = null) {
  const u = new URL(startUrl);
  const bookM = u.pathname.match(/^(\/book\/\d+)\/?(?:_\d+\/?)?$/);
  if (!bookM) return [];
  const bookPath = bookM[1];
  const seenUrls = new Set();
  const collect = (html) => {
    const items = regexLinks(html || '', u.origin, /\.html$/).filter((i) => i.url.includes(bookPath + '/'));
    const unseen = items.filter((i) => !seenUrls.has(i.url)).length;
    for (const i of items) seenUrls.add(i.url);
    return { items, rawCount: unseen };
  };
  const first = await smartGetText(`${u.origin}${bookPath}/`);
  const firstItems = collect(first).items;
  const lastPage = Math.max(0, ...[...first.matchAll(new RegExp(`${bookPath}_(\\d+)/`, 'g'))].map((m) => Number(m[1])));
  const loadPage = (n) => smartGetText(`${u.origin}${bookPath}_${n}/`)
    .catch((e) => { if (!lastPage && e?.status === 404) return ""; throw e; });
  const items = lastPage > 1
    ? await tocPaginated({ ctx, host: u.hostname, firstItems, totalPages: Math.min(lastPage, 400), loadPage, collect })
    : await tocPaginated({ ctx, host: u.hostname, firstItems, maxPages: 60, concurrency: 2, loadPage, collect });
  const byUrl = new Map(items.map((i) => [i.url, i]));
  return [...byUrl.values()];
}
