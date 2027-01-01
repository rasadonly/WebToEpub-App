// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { retryTocPage, smartGetText } from "../fetch/http.js";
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
  merge(collect(await smartGetText(startUrl), startUrl));
  for (let start = 2; start <= 80; start += 8) {
    const pages = Array.from({ length: Math.min(8, 81 - start) }, (_, i) => start + i);
    const htmls = await Promise.all(pages.map((n, i) =>
      retryTocPage(() => smartGetText(`${u.origin}${bookPath}/${n}`).catch((e) => { if (i && e?.status === 404) return ''; throw e; }), byUrl.size)));
    let added = 0, ended = false;
    for (const h of htmls) { const n = h ? merge(collect(h, startUrl)) : 0; added += n; if (!n) ended = true; }
    if (!added || ended) break;
  }
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}
