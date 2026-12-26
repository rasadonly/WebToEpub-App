// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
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
  // The list is JSON inside a JS string: undo the outer escaping only, so
  // quotes within a title stay escaped until the title itself is decoded.
  const flat = String(html || "").replace(/\\(["\\])/g, "$1");
  const re = /"id":"(chapter-(\d+)-[^"]+)","serial":(\d+),[\s\S]{0,400}?"title":"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(flat))) {
    const serial = parseInt(m[3], 10);
    let title = m[4];
    try { title = JSON.parse(`"${title}"`); } catch { /* keep as written */ }
    title = title.replace(/\s+/g, " ").trim();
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
    const chapters = novelFreelyPageChapters(html, slug, origin);
    for (const c of chapters) {
      if (!bySerial.has(c.serial)) bySerial.set(c.serial, c);
    }
    return chapters.length;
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
  const pageState = new Map(); // page -> "ok" | "empty" | "failed"
  const loadPage = async (p) => {
    try {
      return await getText(`${origin}/novel/${slug}?page=${p}`);
    } catch (e) {
      return e?.status === 404 ? "" : null;
    }
  };
  const takePage = (p, html) => {
    const before = bySerial.size;
    const found = html ? take(html) : 0;
    if (pageState.get(p) !== "ok") pageState.set(p, found ? "ok" : html === null ? "failed" : "empty");
    pageCount.set(p, bySerial.size - before + (pageCount.get(p) || 0));
    return bySerial.size - before;
  };
  pageCount.set(1, bySerial.size);
  const fetchPages = async (pages) => {
    let added = 0;
    for (let i = 0; i < pages.length; i += BATCH) {
      const slice = pages.slice(i, i + BATCH);
      const htmls = await Promise.all(slice.map((p) => loadPage(p)));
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
      const short = all.filter((p) => (pageCount.get(p) || 0) < (p < totalPages ? perPage : 1));
      if (!short.length) break;
      await sleepMs(3000);
      await fetchPages(short);
    }
  } else {
    for (let start = 2; start <= MAX_PAGES; start += BATCH) {
      const pages = [];
      for (let p = start; p < start + BATCH; p++) pages.push(p);
      let added = await fetchPages(pages);
      const failed = pages.filter((p) => pageState.get(p) === "failed");
      if (failed.length) added += await fetchPages(failed);
      if (!added) break;
    }
  }
  // Empty pages after the last full one are the end of the list; a page that
  // failed, or came back empty before that, means chapters are missing.
  let lastOk = 1;
  for (const [p, state] of pageState) if (state === "ok") lastOk = Math.max(lastOk, p);
  const lost = [...pageState].filter(([p, state]) => state === "failed" || (state === "empty" && p < lastOk)).length;
  if (lost) throw new Error(`Incomplete chapter list: ${lost} of ${pageState.size + 1} pages could not be loaded — please try again`);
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
