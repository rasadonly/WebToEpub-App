// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { retryTocPage, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- ttshu8 (m.ttshu8.com): the book page's range <select> enumerates
// /book/{id}_{n}/ pages of 50 chapters. Walk the ranges in order.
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
  merge(await smartGetText(startUrl));
  for (let n = 2; n <= 60; n++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${u.origin}${bookPath}_${n}/`), byUrl.size);
    if (!html) break;
    if (!merge(html)) break;
  }
  return [...byUrl.values()];
}
