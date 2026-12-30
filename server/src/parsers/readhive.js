// Readhive (readhive.org): free, no-login releases. The series page
// lists every release in one #releases tab (newest first); each row's
// clean title is span.ml-1, while the row text also carries the age
// ("Chapter 11.3 9 months ago") — the generic config TOC shipped that
// age into chapter titles (30 Dec 2026, series/125300: 53 releases,
// job finished 52 + 1 missing after ~18 min). The host is also
// CF-protected in fetch/http.js: from the Heroku egress the ordinary
// route ladder burned ~90 s on the TOC and lost one chapter to proxy
// failures, while Northflank answered the same TOC in ~3 s, so
// peer/proxy routes go first and direct last.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

export function readhiveChapters(html, tocUrl) {
  const doc = parseHtml(html);
  const seen = new Set();
  const items = [];
  for (const a of doc.querySelectorAll("main div[x-show*='releases'] a[href]")) {
    let url;
    try {
      url = new URL(a.getAttribute("href"), tocUrl);
    } catch {
      continue;
    }
    // Chapter rows are /series/<id>/<chapter>; skip tab/nav links.
    if (!/^\/series\/\d+\/[^/]+\/?$/.test(url.pathname)) continue;
    url.hash = "";
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const title =
      a.querySelector("span.ml-1")?.textContent?.trim() ||
      a.textContent.replace(/\s+/g, " ").trim().replace(/\s+\d+\s+(?:minutes?|hours?|days?|weeks?|months?|years?)\s+ago$/i, "");
    items.push({ url: url.href, title });
  }
  return items.reverse(); // site lists newest first
}

export async function tocReadhive(tocUrl) {
  return readhiveChapters(await smartGetText(tocUrl, 20000, 60000), tocUrl);
}
