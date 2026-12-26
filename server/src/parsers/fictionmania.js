// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// Fictionmania: no per-story TOC and no next/part links — chapters are
// separate storyIDs. One URL = one chapter; body is a single <pre>.
export async function tocFictionmania(url) {
  const doc = parseHtml(await getText(url));
  const title =
    (doc.querySelector("title")?.textContent || "")
      .replace(/^FictionMania Story:\s*/i, "")
      .trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}
