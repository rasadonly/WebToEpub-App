// novelping catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { absoluteUrl, parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { getText } from "../fetch/http.js";
import { NOVELPING_AJAX, NOVELPING_ORIGIN } from "../parsers/novelping.js";

/** Search novelping.com's catalogue via the chapter-archive search API. */
export async function searchNovelPing(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const doc = parseHtml(
    await getText(
      `${NOVELPING_AJAX}/search-novel?keyword=${encodeURIComponent(q)}`
    )
  );
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    // Unwrap proxy-rewritten hrefs first (the Lovable proxy
    // percent-encodes the real URL inside ?url=).
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/\/book\/([^/?#]+)(?:[/?#]|$)/i);
    if (!m || /chapter-\d/i.test(href)) continue;
    const abs = absoluteUrl(NOVELPING_ORIGIN, href);
    if (seen.has(abs)) continue;
    const title =
      (a.textContent || "").trim() ||
      (a.getAttribute("title") || "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({
      title,
      url: abs,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}
