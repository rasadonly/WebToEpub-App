// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, textOf } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getText, tocPaginated } from "../fetch/http.js";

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
  const items = linksFrom(first, base, "a.toc_a");
  const loadPage = (p) => getText(`${base}?toc=${p}`).catch((e) => {
    if (!total && e?.status === 404) return ""; // past the end
    throw e;
  });
  const collect = (html) => linksFrom(html || "", base, "a.toc_a");
  // Newest first: tocPaginated for speed, no ctx emit (preview order).
  // The stated count can overstate the list (empty last page ends
  // normally); without a count, speculative batches stop at empty.
  const all = total && items.length < total
    ? await tocPaginated({ host: "scribblehub.com", firstItems: items, totalPages: Math.ceil(total / 15), loadPage, collect, dedupe: false, allowEmptyPages: true })
    : total
      ? items
      : await tocPaginated({ host: "scribblehub.com", firstItems: items, maxPages: 60, loadPage, collect, dedupe: false });
  return dedupeByUrl(all).reverse();
}
