// touchfluffytail catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { wordpressSearch } from "./_shared.js";

// Search touchfluffytail.org (WordPress GET /?s=...).
export async function searchTouchfluffytail(query, limit = 10) {
  return wordpressSearch("https://touchfluffytail.org", query, limit);
}
