// walkingtheplank catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { efictionSearchPost } from "./_shared.js";

// Search walkingtheplank.org (POST /archive/search.php, searchtype=title).
export async function searchWalkingtheplank(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://walkingtheplank.org", "/archive/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}
