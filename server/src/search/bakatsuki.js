// Baka-Tsuki catalogue search (31 Dec 2026).
// MediaWiki API: GET /project/api.php?action=query&list=search&
// srsearch=...&format=json returns {query: {search: [{title, ...}]}}.
// Verified live 31 Dec 2026: "Chrome Shelled Regios" returns the
// series page first, nonsense "zzzzqqqqxxyy" returns totalhits 0.
// Chapter/volume subpages ("Series:Volume1_Chapter1", "RE:1000") are
// filtered out so results are series pages the converter can open;
// series names containing a colon ("Re:Zero ...") are kept.
import { getJson } from "../fetch/http.js";

const SUBPAGE_RE = /:(?:volume|chapter|illustrations|registration|guideline)\b|:[^:]*_|:\s?\d/i;

export function bakaTsukiSearchResults(data, limit = 10) {
  const hits = data?.query?.search;
  if (!Array.isArray(hits)) return [];
  const out = [];
  const seen = new Set();
  for (const hit of hits) {
    const title = (hit.title || "").trim();
    if (!title || SUBPAGE_RE.test(title) || seen.has(title)) continue;
    seen.add(title);
    out.push({
      title,
      url: `https://www.baka-tsuki.org/project/index.php?title=${encodeURIComponent(title.replace(/ /g, "_"))}`,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchBakaTsuki(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://www.baka-tsuki.org/project/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&srlimit=30`,
    12000
  );
  return bakaTsukiSearchResults(data, limit);
}
