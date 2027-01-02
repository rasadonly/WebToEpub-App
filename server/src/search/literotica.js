// literotica.com catalogue search (2 Jan 2027, step4a).
// Bare-domain API: GET https://literotica.com/api/3/search/stories
// ?params={"q":"..."} — www HTML is bot-walled, the API is open and
// reading is free (no premium/login results to exclude). Series parts
// collapse to one series result; single stories link their story page.
// Hits are title-filtered so a nonsense query returns nothing even if
// the API answers with loosely related stories.
import { literoticaSearchApi } from "../parsers/literotica.js";
import { wordMatcher } from "./_shared.js";

export function literoticaSearchResults(hits, query, limit = 10) {
  const matches = wordMatcher(query);
  const out = [];
  const seen = new Set();
  for (const h of hits || []) {
    const series = h?.series?.meta?.id ? h.series : null;
    const title = (series?.meta?.title || h?.title || "").trim();
    if (!title || !h?.url) continue;
    if (!matches(title) && !matches(h.title || "")) continue;
    const key = series ? `series:${series.meta.id}` : `story:${h.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      url: series
        ? `https://www.literotica.com/series/se/${series.meta.id}`
        : `https://www.literotica.com/s/${h.url}`,
      chapters: series ? (series.meta.order?.length || series.items?.length || 0) : 1,
      author: h.authorname || h.author?.username || "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchLiterotica(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return literoticaSearchResults(await literoticaSearchApi(q), q, limit);
}
