// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, textOf } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { fetchPagesComplete, getText } from "../fetch/http.js";

// ---------------- Dedicated parsers for major sites ----------------
//
// These sites paginate their TOC or serve it from a JSON/AJAX endpoint, so the
// static selector table alone only ever sees the first page (or nothing).
// Ported from the matching WebToEpub parsers.

// --- ScribbleHub: TOC paginated with ?toc=N, newest first ---
export async function tocScribbleHub(url) {
  const base = url.split("?")[0];
  const first = await getText(base);
  const total = parseInt(textOf(parseHtml(first).querySelector("span.cnt_toc")) || "0");
  let items = linksFrom(first, base, "a.toc_a");
  if (total && items.length < total) {
    // 15/page sequential put big books past the reader's 90 s wait.
    const pages = Array.from({ length: Math.ceil(total / 15) - 1 }, (_, i) => i + 2);
    const htmls = await fetchPagesComplete(pages, 8, (p) => getText(`${base}?toc=${p}`));
    for (const h of htmls) items = items.concat(linksFrom(h, base, "a.toc_a"));
    return dedupeByUrl(items).reverse();
  }
  for (let page = 2; page <= 60; page++) {
    if (total && items.length >= total) break;
    let more = [];
    let failure = null;
    for (let attempt = 0; attempt < 3 && !more.length; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1500 * attempt));
      try {
        failure = null;
        more = linksFrom(await getText(`${base}?toc=${page}`), base, "a.toc_a");
      } catch (e) { failure = e; }
    }
    // Past the end a failure is harmless; before it, chapters are missing.
    if (failure && (total ? page <= Math.ceil(total / 15) : failure.status !== 404))
      throw new Error("Incomplete chapter list: a page could not be loaded after retry — please try again");
    if (!more.length) { if (!total) break; continue; }
    items = items.concat(more);
  }
  return dedupeByUrl(items).reverse();
}
