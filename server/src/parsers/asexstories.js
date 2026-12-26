// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// AsexStories: no chapter list and no next/part links — one URL = one
// chapter; body is div.story-block.
export async function tocAsexstories(url) {
  const doc = parseHtml(await getText(url));
  const title = (doc.querySelector("title")?.textContent || "").trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}
