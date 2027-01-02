// alicesw.com catalogue search (2 Jan 2027): the site's own JSON API,
// GET /api/v1/search/books?q=<query> (verified live: real query returns
// items, nonsense query returns []). Book URLs use book_no
// (/books/<book_no>), not the internal id.
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS } from "../fetch/http.js";

export async function searchAlicesw(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const r = await guardedFetch(
    `https://www.alicesw.com/api/v1/search/books?q=${encodeURIComponent(q)}`,
    {
      headers: { ...DEFAULT_HEADERS, Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    }
  );
  if (!r.ok) throw new Error(`AliceSW search failed (HTTP ${r.status})`);
  const j = await r.json().catch(() => null);
  const items = Array.isArray(j?.data?.items) ? j.data.items : [];
  return items
    .filter((b) => b && b.book_no && b.title)
    .slice(0, limit)
    .map((b) => ({
      title: b.title,
      url: `https://www.alicesw.com/books/${b.book_no}`,
      chapters: typeof b.chapter_count === "number" ? b.chapter_count : 0,
      author: b.author_name || b.original_author || "",
      language: "zh",
      source: "alicesw.com",
    }));
}
