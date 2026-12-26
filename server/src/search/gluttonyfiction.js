// gluttonyfiction catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { efictionSearchPost } from "./_shared.js";

// Search gluttonyfiction.com — POST-only, search.php?action=advanced with
// searchtype=advanced (the standard searchtype=title form returns 0).
export async function searchGluttonyfiction(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://gluttonyfiction.com", "/search.php?action=advanced", { searchterm: q, searchtype: "advanced", submit: "Search" }, limit);
}

// Search lumos.sycophanthex.com (POST search.php; searchtype=title must be
// set explicitly — the default penname option returns 0 for title words).
