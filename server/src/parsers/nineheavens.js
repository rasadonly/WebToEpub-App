// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml, plainText } from "../fetch/html.js";
import { smartGetText, tocPaginated } from "../fetch/http.js";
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
    const titles = listTitles(html || '', u.origin);
    const items = regexLinks(html || '', u.origin, /\/chapter-\d+(?:-|\/?$)/)
      .filter((i) => i.url.includes(new URL(base).pathname))
      .map((i) => (titles.has(i.url) ? { ...i, title: titles.get(i.url) } : i));
    return { items, rawCount: items.filter((i) => !byUrl.has(i.url)).length };
  };
  const loadPage = (page) => smartGetText(`${base}?tab=chapters&page=${page}`)
    .catch((e) => { if (e?.status === 404) return ""; throw e; });
  // Unknown total: speculative batches (sequential 50/page put big books
  // past the reader's wait); stop at the first page adding nothing new.
  const first = collect(await loadPage(1));
  for (const i of first.items) byUrl.set(i.url, i);
  if (byUrl.size) {
    const items = await tocPaginated({
      host: u.hostname, firstItems: [], firstPage: 1, maxPages: 400, dedupe: false, loadPage, collect,
    });
    for (const i of items) if (!byUrl.has(i.url) || i.title.length > byUrl.get(i.url).title.length) byUrl.set(i.url, i);
  }
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}
