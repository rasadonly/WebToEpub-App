// siye catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { efictionSearchPost } from "./_shared.js";

// Search siye.co.uk (POST search.php, searchtype=title; GET works too).
export async function searchSiye(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://siye.co.uk", "/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}
