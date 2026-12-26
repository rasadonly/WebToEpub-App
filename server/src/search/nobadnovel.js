// nobadnovel catalogue search (Step 9, 26 Dec 2026).
import { parseHtml } from "../fetch/html.js";
import { mapPool, smartGetText } from "../fetch/http.js";
import { cachedCatalogue, wordMatcher } from "./_shared.js";

const ORIGIN = "https://www.nobadnovel.com";
const MAX_PAGES = 40;

function booksOn(html) {
  const out = [];
  for (const a of parseHtml(html).querySelectorAll("a.line-clamp-2[href]")) {
    const m = (a.getAttribute("href") || "").match(/\/series\/([^/?#]+)\/?$/i);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!m || !title) continue;
    out.push({ title, url: `${ORIGIN}/series/${decodeURIComponent(m[1])}`, chapters: 0, author: "", language: "", source: "" });
  }
  return out;
}

// An Astro site with no search API: its own search box filters the paginated
// /series listing in the browser. The listing is read once and kept.
const catalogue = cachedCatalogue(async () => {
  // Page 1 first: it also reveals how many listing pages exist.
  const first = await smartGetText(`${ORIGIN}/series`, 15000, 45000);
  let maxPage = 1;
  for (const m of first.matchAll(/\/series\/page\/(\d+)/g)) maxPage = Math.max(maxPage, Number(m[1]));
  const numbers = Array.from({ length: Math.min(maxPage, MAX_PAGES) - 1 }, (_, i) => i + 2);
  const rest = await mapPool(numbers, 6, (n) => smartGetText(`${ORIGIN}/series/page/${n}`, 15000, 45000).catch(() => ""));
  const byUrl = new Map([first, ...rest].filter(Boolean).flatMap(booksOn).map((b) => [b.url, b]));
  return { list: [...byUrl.values()], complete: byUrl.size > 0 && rest.every(Boolean) };
});

export async function searchNoBadNovel(query, limit = 10) {
  if (!String(query || "").trim()) return [];
  const matches = wordMatcher(query);
  return (await catalogue()).filter((b) => matches(b.title)).slice(0, limit);
}
