// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, textOf, tryText } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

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
  for (let page = 2; page <= (total ? Math.ceil(total / 15) + 1 : 60); page++) {
    if (total && items.length >= total) break;
    let more = [];
    for (let attempt = 0; attempt < 3 && !more.length; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1500 * attempt));
      more = linksFrom(await tryText(`${base}?toc=${page}`), base, "a.toc_a");
    }
    if (!more.length) { if (!total) break; continue; }
    items = items.concat(more);
  }
  return dedupeByUrl(items).reverse();
}
