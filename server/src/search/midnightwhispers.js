// midnightwhispers catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { efictionSearchPost } from "./_shared.js";

// Search midnightwhispers.net (POST search.php, searchtype=title).
export async function searchMidnightwhispers(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://midnightwhispers.net", "/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}
