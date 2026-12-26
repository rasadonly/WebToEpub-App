// readonlymind catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search readonlymind.com (GET /search/?q=...; results are
// /@<author>/<Story>/ links).
export async function searchReadonlymind(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://readonlymind.com/search/?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://readonlymind.com" + raw;
    const m = raw.match(/readonlymind\.com(\/@[^/?#]+\/[^/?#]+\/)(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://readonlymind.com${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
