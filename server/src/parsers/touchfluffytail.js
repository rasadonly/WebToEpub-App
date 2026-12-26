// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocTouchFluffyTail(url) {
  const doc = parseHtml(await getText(url));
  const h1 = doc.querySelector("h1");
  const title =
    textOf(h1) || (doc.querySelector("title")?.textContent || "").trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}
