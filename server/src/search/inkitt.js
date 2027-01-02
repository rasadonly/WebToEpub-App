// inkitt.com catalogue search attempt (2 Jan 2027, step4a).
// No public search API found (/api/search and /api/stories/search 404);
// the site search page is scraped instead. VM egress CF-walls inkitt
// while prod egress passes free stories, so this route still needs the
// prod proof gate (real + nonsense query) before it can be called
// verified. Charged/app-only cards are excluded like charged chapters.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";
import { INKITT_PAYWALL } from "../parsers/inkitt.js";
import { wordMatcher } from "./_shared.js";

export function inkittSearchResults(html, query, limit = 10) {
  const matches = wordMatcher(query);
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll('a[href*="/stories/"]')) {
    const href = a.getAttribute("href") || "";
    const id = href.match(/\/stories\/(?:[^\/]+\/)?(\d+)(?:[/?#]|$)/)?.[1];
    if (!id || /\/chapters\//.test(href) || seen.has(id)) continue;
    const card = a.closest?.("li, article") || a.parentElement;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim() ||
      (card?.querySelector?.("h2, h3")?.textContent || "").replace(/\s+/g, " ").trim();
    if (!title || !matches(title)) continue;
    // A card pushing charged/app-only reading is not a free result.
    if (card && (INKITT_PAYWALL.test(card.innerHTML || "") || /\bcharged\b/i.test(card.textContent || ""))) continue;
    seen.add(id);
    out.push({
      title,
      url: `https://www.inkitt.com/stories/${id}`,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchInkitt(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://www.inkitt.com/search?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  return inkittSearchResults(html, q, limit);
}
