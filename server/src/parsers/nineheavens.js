// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { retryTocPage, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Nine Heavens (nineheavens.org): the chapter list lives on
// /novels/{slug}/?tab=chapters&page={n}, 50 per page, newest chunk first.
// Chapters are /novels/{slug}/chapter-{n}/ or .../chapter-{n}-{title}/, and a
// page past the last one answers 404.
export async function tocNineHeavens(startUrl) {
  const u = new URL(startUrl);
  const base = `${u.origin}${u.pathname.replace(/\/?$/, '/')}`;
  const chapNum = (href) => parseInt(href.match(/chapter-(\d+)/)?.[1] || '0', 10);
  const byUrl = new Map();
  for (let page = 1; page <= 400; page++) {
    const html = await retryTocPage(() => smartGetText(`${base}?tab=chapters&page=${page}`).catch((e) => {
      if (e?.status === 404) return "";
      throw e;
    }), byUrl.size);
    if (!html) break;
    let found = 0;
    for (const item of regexLinks(html, u.origin, /\/chapter-\d+(?:-|\/?$)/)) {
      if (!item.url.includes(new URL(base).pathname)) continue; // another novel
      if (!byUrl.has(item.url)) { byUrl.set(item.url, item); found++; }
    }
    if (!found) break;
  }
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}
