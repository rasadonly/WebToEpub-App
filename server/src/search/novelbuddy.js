// novelbuddy catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { getJson } from "../fetch/http.js";

// Search novelbuddy.com/.me via the JSON API the NovelSourcery extension
// uses: GET api.novelbuddy.me/titles/search?q=...&limit=...&page=1 returns
// {success, data: {items: [{name, url: "/<slug>", slug, ...}]}, message}.
// Verified live 2026-12-05: "shadow slave" returns Shadow Slave first,
// nonsense "zzzzqqqq" returns items: []. (The site's own search page and
// the older API were the ones returning errors — this route works.)
export async function searchNovelbuddy(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://api.novelbuddy.me/titles/search?q=${encodeURIComponent(q)}&limit=${limit}&page=1`,
    12000
  );
  const items = data?.data?.items;
  if (!data?.success || !Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const it of items) {
    const name = (it.name || "").trim();
    const rel = it.url || (it.slug ? `/${it.slug}` : "");
    if (!name || !rel) continue;
    const abs = `https://novelbuddy.me${rel.startsWith("/") ? rel : "/" + rel}`;
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({ title: name, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
