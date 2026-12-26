// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Metanovel (m.metanovel.org): the book page embeds only a latest-10
// block plus the head of the list; the complete ascending list paginates
// at /book/{id}/chapters/{n} (200 per page, page count linked on page 1).
// The site also prepends a sequential "\u7b2c{seq}\u7ae0 " to each original
// chapter title (which usually carries its own Chinese-numeral heading),
// producing doubled headings — strip the prepended prefix.
export async function tocMetanovel(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.match(/\/book\/(\d+)/)?.[1];
  if (!id) return [];
  const pageItems = (html) => regexLinks(html, u.origin, /\/chapter\/\d+\/?$/)
    .filter((i) => i.url.includes(`/book/${id}/chapter/`))
    .map((i) => ({ ...i, title: (i.title || '').replace(/^\u7b2c\s*\d+\s*\u7ae0\s*/, '') || i.title }));
  const first = await smartGetText(`${u.origin}/book/${id}/chapters/1`);
  let maxPage = 1;
  for (const mm of first.matchAll(/\/chapters\/(\d+)/g)) maxPage = Math.max(maxPage, parseInt(mm[1], 10));
  const pages = new Map([[1, pageItems(first)]]);
  const queue = [];
  for (let n = 2; n <= Math.min(maxPage, 100); n++) queue.push(n);
  let qi = 0;
  const worker = async () => {
    while (qi < queue.length) {
      const n = queue[qi++];
      try { pages.set(n, pageItems(await smartGetText(`${u.origin}/book/${id}/chapters/${n}`))); } catch { /* skip page */ }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const byUrl = new Map();
  for (let n = 1; n <= Math.min(maxPage, 100); n++) for (const it of pages.get(n) || []) if (!byUrl.has(it.url)) byUrl.set(it.url, it);
  return [...byUrl.values()];
}
