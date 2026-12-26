// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { tryText } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- NovelFreely (novelfreely.com) ---
// Next.js site (verified live 2026-12-20): novel /novel/{slug}, chapters
// /novel/{slug}/chapter/chapter-{n}-{uuid} (UUIDs cannot be constructed, so
// TOC pages must be harvested). Each ?page=N TOC page (20 chapters) embeds
// the chapter list as RSC flight JSON with id/serial/title per chapter.
// Chapter prose sits in article#chapter-content as clean paragraphs, with
// a trailing "Next Chapter" paragraph to strip.
export function novelFreelyPageChapters(html, slug, origin) {
  const out = [];
  const flat = String(html || "").replace(/\\"/g, '"').replace(/\\u0026/g, "&");
  const re = /"id":"(chapter-(\d+)-[^"]+)","serial":(\d+),[\s\S]{0,400}?"title":"([^"]*)"/g;
  let m;
  while ((m = re.exec(flat))) {
    const serial = parseInt(m[3], 10);
    const title = m[4].replace(/\s+/g, " ").trim();
    out.push({
      serial,
      url: `${origin}/novel/${slug}/chapter/${m[1]}`,
      title: title || `Chapter ${serial}`,
    });
  }
  return out;
}

export async function tocNovelFreely(url) {
  const m = String(url).match(/novelfreely\.com\/novel\/([a-z0-9][a-z0-9-]*)/i);
  if (!m) throw new Error("NovelFreely: no novel slug in URL");
  const slug = m[1];
  const origin = new URL(url).origin;
  const first = await getText(`${origin}/novel/${slug}`);
  const bySerial = new Map();
  const take = (html) => {
    for (const c of novelFreelyPageChapters(html, slug, origin)) {
      if (!bySerial.has(c.serial)) bySerial.set(c.serial, c);
    }
  };
  take(first);
  // Page count: the raw HTML carries no ?page= links (pagination is
  // client-side), but the flight JSON states the chapter total
  // ("total":4710, mirrored as JSON-LD numberOfPages). Derive pages
  // from that; without a total, walk until a batch adds nothing.
  const flatFirst = first.replace(/\\"/g, '"');
  const totalM = flatFirst.match(/"total"\s*:\s*(\d+)/) || flatFirst.match(/"numberOfPages"\s*:\s*(\d+)/);
  const perPage = Math.max(1, bySerial.size);
  let totalPages = totalM ? Math.ceil(parseInt(totalM[1], 10) / perPage) : 0;
  for (const pm of first.matchAll(/[?&]page=(\d+)/g)) totalPages = Math.max(totalPages, parseInt(pm[1], 10));
  // 20 chapters per page means a 4,700-chapter novel spans ~236 pages;
  // fetch in parallel batches (the streaming TOC route carries long
  // walks; batches keep the plain route as fast as the proxies allow).
  const BATCH = 16;
  const MAX_PAGES = 2000;
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  // NovelFreely throttles after a burst (observed live 2026-12-20: one
  // walk returned all 4,710 chapters, the next truncated at 4,270).
  // Track which pages came back short and re-fetch just those pages in
  // later rounds instead of silently shipping a truncated TOC.
  const pageCount = new Map();
  const takePage = (p, html) => {
    const before = bySerial.size;
    if (html) take(html);
    pageCount.set(p, bySerial.size - before + (pageCount.get(p) || 0));
    return bySerial.size - before;
  };
  pageCount.set(1, bySerial.size);
  const fetchPages = async (pages) => {
    let added = 0;
    for (let i = 0; i < pages.length; i += BATCH) {
      const slice = pages.slice(i, i + BATCH);
      const htmls = await Promise.all(slice.map((p) => tryText(`${origin}/novel/${slug}?page=${p}`)));
      slice.forEach((p, j) => { added += takePage(p, htmls[j]); });
      await sleepMs(250);
    }
    return added;
  };
  if (totalPages) {
    const all = [];
    for (let p = 2; p <= Math.min(totalPages, MAX_PAGES); p++) all.push(p);
    await fetchPages(all);
    for (let round = 0; round < 3; round++) {
      const short = all.filter((p) => (pageCount.get(p) || 0) < perPage && p < totalPages);
      if (!short.length) break;
      await sleepMs(3000);
      await fetchPages(short);
    }
  } else {
    for (let start = 2; start <= MAX_PAGES; start += BATCH) {
      const pages = [];
      for (let p = start; p < start + BATCH; p++) pages.push(p);
      if (!(await fetchPages(pages))) break;
    }
  }
  if (!bySerial.size) throw new Error("NovelFreely: no chapters found");
  return [...bySerial.values()].sort((a, b) => a.serial - b.serial).map(({ url: u, title }) => ({ url: u, title }));
}

export async function bodyNovelFreely(url) {
  const doc = parseHtml(await getText(url));
  const article = doc.querySelector("article#chapter-content, article");
  if (!article) return extractWithSelector(doc, "article#chapter-content, article");
  article.querySelectorAll("a, button, script, ins").forEach((e) => e.remove());
  const ps = article.querySelectorAll("p");
  const last = ps[ps.length - 1];
  if (last && /^(next chapter|previous chapter)$/i.test((last.textContent || "").trim())) last.remove();
  return article.innerHTML;
}
