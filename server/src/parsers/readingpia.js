// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- Readingpia (readingpia.me): prose is server-rendered but interleaved
// with decoy blocks carrying inline display:none styles and garbage text.
// Strip every display:none element inside the chapter container, then
// extract as usual.
export async function bodyReadingpia(url) {
  const html = await smartGetText(url);
  const doc = parseHtml(html);
  doc.querySelectorAll('[style*="display:none"], [style*="display: none"]').forEach((el) => el.remove());
  const out = extractWithSelector(doc, 'div#chapter-body, div.chapter-body, main, article');
  if (out && out.replace(/<[^>]+>/g, '').trim().length > 200) return out;
  return bodyGeneric(url, 'div#chapter-body, div.chapter-body, main, article');
}
