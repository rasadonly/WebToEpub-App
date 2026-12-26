// althistory catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search althistory.com (XenForo GET /search/search?keywords=...; results
// are /threads/<slug>.<id>/ links).
export async function searchAlthistory(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://www.althistory.com/search/search?keywords=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  // Scope to the results list (.block-body): the whole page also carries
  // /threads/ links from the sidebar/trending widgets, and the sticky
  // "Welcome to AltHistory!" thread appears on every search page (even a
  // nonsense query) outside the results list.
  for (const a of doc.querySelectorAll(".block-body a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://www.althistory.com" + raw;
    // Result title links point at the matching POST
    // (/threads/<slug>.<id>/page-N#post-M), not the thread root — accept
    // both and canonicalise to the thread root.
    const m = raw.match(/althistory\.com\/threads\/([^/?#]+\.\d+)(?:\/|$|[?#])/i);
    if (!m) continue;
    const abs = `https://www.althistory.com/threads/${m[1]}/`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
