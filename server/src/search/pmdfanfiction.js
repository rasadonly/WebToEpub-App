// pmdfanfiction catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { wordpressSearch } from "./_shared.js";

// Search pmdfanfiction.com (WordPress GET /?s=...).
export async function searchPmdfanfiction(query, limit = 10) {
  return wordpressSearch("https://pmdfanfiction.com", query, limit);
}
