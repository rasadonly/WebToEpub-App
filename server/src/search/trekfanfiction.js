// trekfanfiction catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { wordpressSearch } from "./_shared.js";

// Search trekfanfiction.net (WordPress GET /?s=...).
export async function searchTrekfanfiction(query, limit = 10) {
  return wordpressSearch("https://trekfanfiction.net", query, limit);
}
