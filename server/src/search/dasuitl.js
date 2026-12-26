// dasuitl catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search dasuitl.com (GET /?s=...; WordPress search — results are
// <article> elements, a mix of chapter posts (type-post, under /wn/) and
// novel pages (type-page, at the site root). Only the novel pages are
// usable search results. Verified live 2026-12-01 (probe, query
// "Child Actor"): the novel page comes back as a type-page article.
export async function searchDasuitl(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://dasuitl.com/?s=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const art of doc.querySelectorAll("article")) {
    const cls = art.getAttribute("class") || "";
    if (!cls.includes("type-page")) continue;
    const a = art.querySelector("a[href]");
    if (!a) continue;
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/^https:\/\/dasuitl\.com\/([^\/]+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    if (m[1].toLowerCase() === "wn") continue;
    const abs = `https://dasuitl.com/${m[1]}/`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search xiaxuenovels.xyz (GET /?s=...; WordPress search — results are
// <article> elements, a mix of chapter posts (type-post) and novel pages
// (type-page). Only the novel pages are usable; the /novels/ listing page
// is a type-page too and must be excluded. Verified live 2026-12-01
// (probe, query "Bleach"): "Bleach: Secret Intentions" is the first
// type-page result.
