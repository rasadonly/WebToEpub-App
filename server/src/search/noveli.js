// noveli catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { noveliGet } from "../parsers/noveli.js";

/** Search noveli.to's catalogue. */
export async function searchNoveli(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await noveliGet(
    `/novels/search?q=${encodeURIComponent(q)}&limit=${limit}`
  );
  const novels = data?.data || [];
  return novels.map((n) => ({
    title: n?.title || "",
    url: n?.slug ? `https://noveli.to/novel/${n.slug}` : "",
    chapters:
      typeof n?.chapter_count === "number" ? n.chapter_count : 0,
    author: n?.author || "",
    language: n?.original_language || "",
    source: n?.source_type || "",
  }));
}

/** Search mubooks.com's catalogue: GET /browse?q=<query> (/search 404s).
 * Matches by title. */
