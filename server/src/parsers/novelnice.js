// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText, retryTocPage } from "../fetch/http.js";

// --- NovelNice (novelnice.com) ---
// The site moved from WordPress/Madara to a Next.js design (verified live
// 2026-12-20): novel /read/{slug}, chapters /read/{slug}/chapter-{n}, prose
// in .chapter-prose, and the full chapter list paginated at
// /read/{slug}/chapters?page=N (100 per page, real titles). The novel page
// itself only shows chapter 1 plus the latest 50, so the TOC must walk the
// /chapters pages. Chapter hrefs may arrive proxy-wrapped, so chapter
// numbers are read from the href and canonical URLs are rebuilt.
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
  for (let page = 1; page <= 80; page++) {
    const html = await retryTocPage(() => getText(`${origin}/read/${slug}/chapters?page=${page}`), byNum.size);
    if (!html) break;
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
    // A middle page can list fewer than 100 (verified: page 4 of a
    // 947-chapter novel lists 98), so only an empty page ends the walk.
    if (!added) break;
  }
  if (!byNum.size) throw new Error("NovelNice: no chapters found");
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
