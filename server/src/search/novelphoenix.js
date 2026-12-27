// novelphoenix catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search novelphoenix.com (GET /search?keyword=...&type=title&page=1;
// results are li.novel-item rows, title in h4.novel-title, link to
// /novel/<slug>). Two traps, both verified live 2026-12-05: (1) a no-match
// page still renders 12 popular novels under section#popular-novels, so
// those rows are skipped — real results sit outside that section; (2) the
// search page is served via the Lovable proxy, so hrefs are proxy-wrapped
// and must be unwrapped. Title text carries "Rank N / Ch. N" after the
// first line, so only the first line is kept.
export async function searchNovelphoenix(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://novelphoenix.com/search?keyword=${encodeURIComponent(q)}&type=title&page=1`,
    7000,
    17000,
    { urgent: true }
  );
  const doc = parseHtml(html);
  const inPopular = (el) => {
    let p = el;
    while (p) {
      const cls = (p.getAttribute && p.getAttribute("class")) || "";
      if (cls.split(/\s+/).includes("popular-novels")) return true;
      p = p.parentElement;
    }
    return false;
  };
  const out = [];
  const seen = new Set();
  for (const li of doc.querySelectorAll("li.novel-item")) {
    if (inPopular(li)) continue;
    const a = li.querySelector("h4.novel-title a") || li.querySelector("a[href]");
    if (!a) continue;
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://novelphoenix.com" + raw;
    const m = raw.match(/novelphoenix\.com\/novel\/([a-z0-9][a-z0-9\-]*)/i);
    if (!m) continue;
    const abs = `https://novelphoenix.com/novel/${m[1]}`;
    if (seen.has(abs)) continue;
    // Trim BEFORE splitting: the anchor text starts with a newline, so
    // splitting the raw text yields an empty first line (caught live
    // 2026-12-05 — every result was dropped by the title check).
    const title = (a.textContent || "").trim().split("\n")[0].trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
