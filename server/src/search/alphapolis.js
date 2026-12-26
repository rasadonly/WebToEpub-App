// alphapolis catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search alphapolis.co.jp (GET /search?query=...; results link to
// /novel/<novelId>/<episodeId> — normalize to the work page
// /novel/<novelId>, which embeds the full episode list for tocAlphapolis).
// Verified live 2026-11-30 (probe, query "reincarnation"): 10 hits.
export async function searchAlphapolis(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  let html;
  try {
    html = await smartGetText(
      `https://www.alphapolis.co.jp/search?category=novel&query=${encodeURIComponent(q)}`,
      7000,
      17000
    );
  } catch (e) {
    // Alphapolis answers 404 when the query matches nothing — that is an
    // empty result, not an error (verified live 2026-11-30: nonsense query
    // "zzzzqqqq" 404s while "reincarnation" returns 10 hits).
    if (e && e.status === 404) return [];
    throw e;
  }
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/\/novel\/(\d+)(?:\/\d+)?(?:[/?#]|$)/i);
    if (!m) continue;
    const abs = `https://www.alphapolis.co.jp/novel/${m[1]}`;
    if (seen.has(abs)) continue;
    const title =
      (a.textContent || "").trim() ||
      (a.getAttribute("title") || "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({
      title,
      url: abs,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}
