// whofic catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { smartGetText } from "../fetch/http.js";
import { efictionSearchResults } from "./_shared.js";

// Search whofic.com — GET only: direct POST returns a 5 KB stub, but GET
// search.php?action=advanced&searchterm=...&wordlow=-500&wordhigh=1000000
// &submit=Go works (verified live 2026-12-06).
export async function searchWhofic(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const url = `https://whofic.com/search.php?action=advanced&searchterm=${encodeURIComponent(q)}&wordlow=-500&wordhigh=1000000&submit=Go`;
  const html = await smartGetText(url, 7000, 17000);
  return efictionSearchResults(html, url, limit);
}
