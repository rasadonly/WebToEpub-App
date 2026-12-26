// mediaminer catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search mediaminer.org (GET /fanfic/src.php?srch=...&srcht=srcht — the
// srcht=srcht param selects Title search; without it the page returns the
// default Most Visited listing for any query). Results are
// /fanfic/s/<fandom>/<slug>/<id> story links.
export async function searchMediaminer(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://www.mediaminer.org/fanfic/src.php?srch=${encodeURIComponent(q)}&srcht=srcht`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://www.mediaminer.org" + raw;
    const m = raw.match(/mediaminer\.org(\/fanfic\/s\/[^/?#]+\/[^/?#]+\/\d+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://www.mediaminer.org${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
