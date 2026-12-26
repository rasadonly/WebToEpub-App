// novelfrance catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { getJson } from "../fetch/http.js";

// Search novelfrance.fr (French) via its JSON API:
// GET novelfrance.fr/api/search?q=... returns {novels: [{title, slug}]}.
// Verified live 2026-12-06: "shadow" returns 12 (Shadow Slave first);
// nonsense "zzzzqqqq" returns 0. The param MUST be q= — ?query= and
// /api/novels?search= both ignore the query and return fixed lists.
export async function searchNovelFrance(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://novelfrance.fr/api/search?q=${encodeURIComponent(q)}`,
    12000
  );
  const items = data?.novels;
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const it of items) {
    const title = (it.title || "").trim();
    const slug = (it.slug || "").trim();
    if (!title || !slug) continue;
    const abs = `https://novelfrance.fr/novel/${slug}`;
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "French", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
