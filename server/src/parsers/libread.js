// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText, tocPaginated } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// Regex anchor extraction for pages whose markup breaks the DOM parser
// (linkedom returns an empty tree on some large/malformed documents, e.g.
// nested <body> tags in AJAX archive fragments).

// --- Libread (libread.com, FreeWebNovel-family layout): the book page
// server-renders range 1 (40 chapters) and links further ranges at
// /libread/{slug}-{id}/{n}. Walk the ranges and sort by chapter number.
export async function tocLibread(startUrl) {
  const u = new URL(startUrl);
  const bookPath = u.pathname.replace(/\/$/, '');
  const chapNum = (href) => parseInt(href.match(/chapter-(\d+)/)?.[1] || '0', 10);
  const collect = (html, base) => regexLinks(html, base, /\/chapter-\d+/).filter((i) => i.url.includes(bookPath));
  const byUrl = new Map();
  const merge = (items) => {
    let added = 0;
    for (const it of items) {
      const prev = byUrl.get(it.url);
      if (!prev) { byUrl.set(it.url, it); added++; }
      else if ((it.title || '').length > (prev.title || '').length) byUrl.set(it.url, it);
    }
    return added;
  };
  const firstItems = collect(await smartGetText(startUrl), startUrl);
  merge(firstItems);
  // Unknown range count: speculative batches stop at the first range
  // with no new chapters (collect rawCount counts only unseen urls).
  const items = firstItems.length ? await tocPaginated({
    host: u.hostname, firstItems: [], firstPage: 1, maxPages: 80, dedupe: false,
    loadPage: (n) => smartGetText(`${u.origin}${bookPath}/${n}`)
      .catch((e) => { if (n > 2 && e?.status === 404) return ''; throw e; }),
    collect: (html) => { const found = html ? collect(html, startUrl) : [];
      return { items: found, rawCount: found.filter((i) => !byUrl.has(i.url)).length }; },
  }) : [];
  merge(items);
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}
