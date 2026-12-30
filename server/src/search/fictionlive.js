// fiction.live catalogue search (31 Dec 2026).
// The site's own search box calls GET /api/discovery/suggest?q=... which
// returns {tags, authors, stories: [{_id, t, u: [{n}], ...}]}. Verified
// live 31 Dec 2026: "A Colorful Life" returns that story first,
// nonsense "zzzzqqqqxxyy" returns stories: []. Any slug works in the
// story URL (the id is what matters), so the slug is derived from the
// title the same way the site builds it.
import { getJson } from "../fetch/http.js";

export function fictionLiveSearchResults(data, limit = 10) {
  const stories = data?.stories;
  if (!Array.isArray(stories)) return [];
  const out = [];
  const seen = new Set();
  for (const s of stories) {
    const title = (s.t || "").trim();
    const id = s._id || "";
    if (!title || !id || seen.has(id)) continue;
    seen.add(id);
    const slug = title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "story";
    out.push({
      title,
      url: `https://fiction.live/stories/${slug}/${id}/home`,
      chapters: 0,
      author: s.u?.[0]?.n || "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchFictionLive(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://fiction.live/api/discovery/suggest?q=${encodeURIComponent(q)}`,
    12000
  );
  return fictionLiveSearchResults(data, limit);
}
