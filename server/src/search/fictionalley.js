// fictionalley catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search fictionalley-archive.org (GET /stories?Title=...). QUIRK: the
// Title filter only matches LOWERCASE queries (?Title=Blood returns 0,
// ?Title=blood returns genuine matches) — lowercase the query.
export async function searchFictionalley(query, limit = 10) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const html = await smartGetText(
    `https://fictionalley-archive.org/stories?Title=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://fictionalley-archive.org" + raw;
    const m = raw.match(/fictionalley-archive\.org(\/authors\/[^/?#]+\/[^/?#]+\.html)(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://fictionalley-archive.org${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
