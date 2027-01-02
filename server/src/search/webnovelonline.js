// webnovelonline.com catalogue search.
//
// The site is a SPA over api.novelbuddy.me (its bundle searches
// /titles/search?q=…&page=…&limit=24); book addresses are
// webnovelonline.com/novel/{slug} with the API's hyphen slug, which
// tocNovelBuddy resolves (underscore spellings are normalised there).
// Verified live 2 Jan 2027: "the beginning after the end" returns
// The Beginning After The End (Web Novel), slug
// the-beginning-after-the-end, 532 chapters; the underscore form and
// nonsense queries return items: [].
// Parent: register in search/index.js + registry (shared files).
import { getJson } from "../fetch/http.js";

export async function searchWebNovelOnline(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://api.novelbuddy.me/titles/search?q=${encodeURIComponent(q)}&page=1&limit=${limit}`,
    12000
  );
  const items = data?.data?.items;
  if (!data?.success || !Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const it of items) {
    const name = (it.name || "").trim();
    const slug = (it.slug || "").trim();
    if (!name || !slug) continue;
    const abs = `https://webnovelonline.com/novel/${slug}`;
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({
      title: name,
      url: abs,
      chapters: it.stats?.chapters_count || 0,
      author: it.authors?.[0]?.name || "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}
