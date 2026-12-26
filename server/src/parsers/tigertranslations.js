// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- TigerTranslations (tigertranslations.org): the config's div.the-content
// selector is dead (the theme changed); the series page's div.entry-content
// holds plain runs of chapter anchors. Keep that element's dated/short
// chapter posts, sorted by chapter number; the page after it links other
// series, so it is searched only when the element holds no chapters.
export async function tocTigerTranslations(startUrl) {
  const html = await smartGetText(startUrl);
  const start = html.indexOf('entry-content');
  const region = start >= 0 ? html.slice(start, start + 600000) : html;
  const chaptersIn = (part) => regexLinks(part, startUrl, /\/(\d{4}\/\d{2}\/\d{2}\/)?[a-z0-9-]+-?\d+\/?$/)
    .filter((i) => /chapter\s*\d/i.test(i.title) || /-\d+\/?$/.test(new URL(i.url).pathname));
  const content = [...parseHtml(html).querySelectorAll(".entry-content")].map((el) => el.innerHTML).join("");
  const own = chaptersIn(content);
  const items = own.length ? own : chaptersIn(region);
  const num = (x) => parseInt((x.title.match(/chapter\s*(\d+)/i) || x.url.match(/-(\d+)\/?$/))?.[1] || '0', 10);
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}
