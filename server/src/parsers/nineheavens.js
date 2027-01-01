// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml, plainText } from "../fetch/html.js";
import { retryTocPage, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Nine Heavens (nineheavens.org): the chapter list lives on
// /novels/{slug}/?tab=chapters&page={n}, 50 per page, newest chunk first.
// Chapters are /novels/{slug}/chapter-{n}/ or .../chapter-{n}-{title}/, and a
// page past the last one answers 404. A list entry (a.ct) holds number, name,
// date and reading time; only the first two belong in the title.
function listTitles(html, origin) {
  const titles = new Map();
  for (const a of parseHtml(html).querySelectorAll("a.ct[href]")) {
    const name = plainText(a.querySelector(".ct-t b")?.innerHTML || "");
    const num = plainText(a.querySelector(".ct-n")?.innerHTML || "");
    if (!name && !num) continue;
    const title = !name ? `Chapter ${num}` : !num || /^chapter\b/i.test(name) ? name : `Chapter ${num}: ${name}`;
    titles.set(absoluteUrl(origin, a.getAttribute("href")), title);
  }
  return titles;
}

export async function tocNineHeavens(startUrl) {
  const u = new URL(startUrl);
  const base = `${u.origin}${u.pathname.replace(/\/?$/, '/')}`;
  const chapNum = (href) => parseInt(href.match(/chapter-(\d+)/)?.[1] || '0', 10);
  const byUrl = new Map();
  const collect = (html) => {
    let found = 0;
    const titles = listTitles(html, u.origin);
    for (const item of regexLinks(html, u.origin, /\/chapter-\d+(?:-|\/?$)/)) {
      if (!item.url.includes(new URL(base).pathname)) continue;
      if (!byUrl.has(item.url)) found++;
      if (titles.has(item.url)) item.title = titles.get(item.url);
      else if (byUrl.has(item.url)) continue;
      byUrl.set(item.url, item);
    }
    return found;
  };
  const load = (page) => retryTocPage(() => smartGetText(`${base}?tab=chapters&page=${page}`).catch((e) => {
    if (e?.status === 404) return "";
    throw e;
  }), byUrl.size);
  // Unknown total: speculative batches of 8 (sequential 50/page put big
  // books past the reader's 90 s wait); stop when a batch adds nothing.
  const firstHtml = await load(1); if (firstHtml) collect(firstHtml);
  for (let start = 2; start <= 400 && byUrl.size; start += 8) {
    const pages = Array.from({ length: Math.min(8, 401 - start) }, (_, i) => start + i);
    const htmls = await Promise.all(pages.map(load));
    let added = 0, ended = false;
    for (const h of htmls) { const n = h ? collect(h) : 0; added += n; if (!n) ended = true; }
    if (!added || ended) break;
  }
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}
