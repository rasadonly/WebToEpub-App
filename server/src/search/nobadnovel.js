// nobadnovel catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- NoBadNovel (nobadnovel.com): an Astro site with no search API — the
// /series listing is paginated (~24 per page) and the search box on the
// site filters client-side, so fetch the listing pages and filter by title.
export async function searchNoBadNovel(query, limit = 10) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const ORIGIN = "https://www.nobadnovel.com";
  const collect = (html) => {
    const doc = parseHtml(html);
    const out = [];
    for (const a of doc.querySelectorAll("a.line-clamp-2[href]")) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/\/series\/([^/?#]+)\/?$/i);
      if (!m) continue;
      const title = (a.textContent || "").replace(/\s+/g, " ").trim();
      if (!title) continue;
      out.push({
        title,
        url: `${ORIGIN}/series/${decodeURIComponent(m[1])}`,
        chapters: 0,
        author: "",
        language: "",
        source: "",
      });
    }
    return out;
  };
  // Page 1 first: it also reveals how many listing pages exist.
  const first = await smartGetText(`${ORIGIN}/series`, 15000, 45000);
  let maxPage = 1;
  for (const m of first.matchAll(/\/series\/page\/(\d+)/g)) {
    maxPage = Math.max(maxPage, parseInt(m[1], 10));
  }
  const pages = [first];
  if (maxPage > 1) {
    const rest = await Promise.all(
      Array.from({ length: Math.min(maxPage, 20) - 1 }, (_, i) =>
        smartGetText(`${ORIGIN}/series/page/${i + 2}`, 15000, 45000).catch(() => "")
      )
    );
    pages.push(...rest);
  }
  const seen = new Set();
  const out = [];
  for (const html of pages) {
    if (!html) continue;
    for (const item of collect(html)) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      if (item.title.toLowerCase().includes(q)) {
        out.push(item);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}
