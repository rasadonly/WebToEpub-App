// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { fetchPagesComplete, smartGetText } from "../fetch/http.js";

// --- TruyenFull (truyenfull.live) ---
// Chapter list is paginated at /<slug>/trang-N/, 50 per page (verified
// live 2026-12-06: Đấu Phá Thương Khung page 1 = ch 1–50, page 2 =
// ch 51–100, pagination runs to /trang-33/). Total pages come from the
// hidden input#total-page, falling back to the largest /trang-N/ link,
// falling back to walking until a page has no chapter links. Chapter
// pages carry the prose in div#chapter-c (8,761 chars for ch 1).
export async function tocTruyenfull(url) {
  const m = String(url).match(/truyenfull\.live\/([a-z0-9][a-z0-9\-]*)/i);
  if (!m) throw new Error("TruyenFull: no novel slug in URL");
  const slug = m[1];
  const base = `https://truyenfull.live/${slug}`;
  const byNum = new Map();
  const collect = (doc) => {
    const links = [...doc.querySelectorAll("ul.list-chapter a[href]")];
    const all = links.length ? links : [...doc.querySelectorAll("a[href*=/chuong-]")];
    for (const a of all) {
      let raw = unwrapProxyUrl(a.getAttribute("href") || "");
      if (raw.startsWith("/")) raw = "https://truyenfull.live" + raw;
      const cm = raw.match(/\/chuong-(\d+)\//);
      if (!cm) continue;
      const num = Number(cm[1]);
      if (!byNum.has(num)) {
        const title =
          (a.textContent || "").replace(/\s+/g, " ").trim() || `Chương ${num}`;
        byNum.set(num, { url: raw, title });
      }
    }
    return all.length;
  };
  const firstHtml = await smartGetText(`${base}/`, 15000, 45000);
  const firstDoc = parseHtml(firstHtml);
  collect(firstDoc);
  let total = 1;
  const totalInput = firstDoc.querySelector("input#total-page");
  const totalVal = totalInput ? Number(totalInput.getAttribute("value")) : NaN;
  if (Number.isFinite(totalVal) && totalVal > 0) {
    total = totalVal;
  } else {
    for (const a of firstDoc.querySelectorAll("a[href*=/trang-]")) {
      const pm = (a.getAttribute("href") || "").match(/\/trang-(\d+)\//);
      if (pm) total = Math.max(total, Number(pm[1]));
    }
  }
  total = Math.min(total, 200);
  // Parallel like NovelFull (1 Jan 2027): sequential full pages put big
  // books past the live reader's 90 s wait; host pacing still applies.
  const pages = Array.from({ length: total - 1 }, (_, i) => i + 2);
  const htmls = await fetchPagesComplete(pages, 8, (page) =>
    smartGetText(`${base}/trang-${page}/`, 15000, 45000));
  for (const html of htmls) collect(parseHtml(html));
  if (!byNum.size) throw new Error("TruyenFull: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}
