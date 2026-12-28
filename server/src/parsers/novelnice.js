// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText, incompleteError, mapPool, retryTocPage } from "../fetch/http.js";

// --- NovelNice (novelnice.com) ---
// The site moved from WordPress/Madara to a Next.js design (verified live
// 2026-12-20): novel /read/{slug}, chapters /read/{slug}/chapter-{n}, prose
// in .chapter-prose, and the full chapter list paginated at
// /read/{slug}/chapters?page=N (100 per page, real titles). The novel page
// itself only shows chapter 1 plus the latest 50, so the TOC must walk the
// /chapters pages. Chapter hrefs may arrive proxy-wrapped, so chapter
// numbers are read from the href and canonical URLs are rebuilt.
//
// The page walk is the live reader's weak spot (2026-12-28): a 2,604-chapter
// book is 27 list pages, and fetching them one by one took 27-41 s on prod —
// past the reader's server wait, so it fell back to the equally sequential
// browser parser and failed. Page 1 states the page count ("Page 1 / 27"),
// so the rest are fetched 3 at a time (gentle: this host's Cloudflare wall
// trips on bursts). Unknown page count keeps the old sequential walk.
export function novelNiceCleanTitle(raw, n) {
  let t = String(raw || "").replace(/\s+/g, " ").trim();
  t = t.replace(new RegExp(`^${n}\\s+Chapter\\s+${n}\\s+`, "i"), "");
  t = t.replace(new RegExp(`^Chapter\\s+${n}\\s*[:\\-]?\\s*`, "i"), "");
  return t ? `Chapter ${n}: ${t}` : `Chapter ${n}`;
}

export async function tocNovelNice(url) {
  const m = String(url).match(/novelnice\.com\/read\/([a-z0-9][a-z0-9-]*)/i);
  if (!m) throw new Error("NovelNice: no novel slug in URL");
  const slug = m[1];
  const origin = new URL(url).origin;
  const byNum = new Map();
  const collect = (html) => {
    if (!html) return 0;
    const doc = parseHtml(html);
    let added = 0;
    doc.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || "";
      const cm = decodeURIComponent(href).match(new RegExp(`/read/${slug}/chapter-(\\d+)`, "i"));
      if (!cm) return;
      const n = parseInt(cm[1], 10);
      if (byNum.has(n)) return;
      const ps = a.querySelectorAll("p");
      const sub = ps.length > 1 ? textOf(ps[1]) : "";
      byNum.set(n, { url: `${origin}/read/${slug}/chapter-${n}`, title: novelNiceCleanTitle(sub, n) });
      added++;
    });
    return added;
  };
  const fetchPage = (page, collected) =>
    retryTocPage(() => getText(`${origin}/read/${slug}/chapters?page=${page}`), collected);

  const first = await fetchPage(1, 0);
  if (!collect(first)) throw new Error("NovelNice: no chapters found");
  const totalPages = Math.min(80, parseInt(String(first).match(/Page\s+1\s*\/\s*(\d+)/)?.[1] || "0", 10));
  if (totalPages > 1) {
    const pages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
    const htmls = await mapPool(pages, 3, (page) => fetchPage(page, byNum.size));
    // A middle page can list fewer than 100 (verified: page 4 of a
    // 947-chapter novel lists 98), so every stated page is read; an empty
    // one inside the stated count means the list came back incomplete.
    for (const html of htmls) {
      if (!collect(html)) throw incompleteError("NovelNice chapter list: a stated page came back empty");
    }
  } else {
    for (let page = 2; page <= 80; page++) {
      if (!collect(await fetchPage(page, byNum.size))) break;
    }
  }
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

export async function bodyNovelNice(url) {
  const doc = parseHtml(await getText(url));
  const prose = doc.querySelector(".chapter-prose");
  if (!prose) return extractWithSelector(doc, ".chapter-prose, article, .entry-content");
  // The first paragraph repeats the chapter heading twice before the prose
  // starts ("1: Chapter 1: X 1: Chapter 1: X When ..."). Strip the repeated
  // heading prefix when the same segment appears back to back.
  const first = prose.querySelector("p");
  if (first) {
    const t = first.textContent || "";
    const dup = t.match(/^(.{4,90}?)\1\s*/);
    if (dup && /chapter|prologue|episode|part/i.test(dup[1])) first.textContent = t.slice(dup[0].length);
  }
  return prose.innerHTML;
}
