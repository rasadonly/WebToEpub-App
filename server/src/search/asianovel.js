// asianovel catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search asianovel.net (GET /?s=...; results are <article> cards, each
// linking to /story/<id>/). The card title lives in the cover image alt
// when present, else in the card text after the description ellipsis and
// before the author @handle. Verified live 2026-12-01 (probe, query
// "Price of Love"): the story /story/3927/ comes back first.
export async function searchAsianovel(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://www.asianovel.net/?s=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const art of doc.querySelectorAll("article")) {
    const a = art.querySelector("a[href]");
    if (!a) continue;
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/\/story\/(\d+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://www.asianovel.net/story/${m[1]}/`;
    if (seen.has(abs)) continue;
    let title = "";
    const img = art.querySelector("img");
    if (img) title = (img.getAttribute("alt") || "").trim();
    if (!title) {
      const text = (art.textContent || "").replace(/\s+/g, " ").trim();
      if (text.includes("\u2026") && text.includes(" @")) {
        const after = text.split("\u2026").pop() || "";
        title = (after.split(" @")[0] || "").trim();
      }
    }
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search literotica.com (GET search.literotica.com/?query=...; results are
// /s/<slug> story links, title in the <h4> inside the link). The bare
// search URL is just the search page and ?q= returns nothing — ?query= is
// the working parameter. A /s/ chapter link resolves to its full series
// via tocLiterotica, so returning /s/ links is correct. Verified live
// 2026-12-01 (probe, query "dragon"): 50 story links.
