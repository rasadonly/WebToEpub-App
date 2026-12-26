// readnovel catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { DEFAULT_HEADERS } from "../fetch/http.js";

// --- Read-Novel (read-novel.com): an EmpireCMS site (CF-fronted but not
// blocking; free, no login).
//   Novel page: /novel<novelId>-<slug>.html
//   Chapter URL: /novel<novelId>-<slug>/chapter<chapterId>-chapter-<N>-<title-slug>.html
//   Chapter prose: <div class="chapter-content"> (exactly one per page).
//   Search: POST /e/search/index.php (keyboard, show, searchget) — it
//     302-redirects to /e/search/result/?searchid=<id>.
//   Title: "<Title> - Read Novel" — strip the suffix. No og: tags.
//     Cover is /files/novel/<slug>.jpg. Author is a[itemprop="author"].
//   TOC LIMITATION: the novel page only lists the FIRST 50 and LAST 6
//     chapters (56 total for a 6118-chapter novel). There is no pagination,
//     no bulk chapter-list endpoint, no RSS/sitemap, and the admin-ajax
//     list_chap endpoint 404s. The only way to get the full list is walking
//     the a#next_chap "Read next chapter" link on each chapter page.
//     Chapter URLs CANNOT be constructed from the number alone (chapterId
//     is a database ID that does not reliably equal N-1), so the TOC uses
//     the actual hrefs from the page / chain. The chain walk is sequential
//     and slow for very large novels, so it is capped at 2000 chain fetches
//     AND an 18 s wall-clock budget (the /api/toc preview answers within
//     24 s, so the walk must return before that or the preview errors);
//     it returns whatever was collected, deduped and sorted.
//     For novels with <=56 chapters the novel page alone is complete.
// Verified live on Martial Peak (6118 chapters).
const READNOVEL_ORIGIN = "https://read-novel.com";

/** Search read-novel.com's catalogue: POST /e/search/index.php with
 * keyboard=<query>, show=title,writer,byr, searchget=1. It 302-redirects
 * to /e/search/result/?searchid=<id>; follow the redirect and parse the
 * novel links from the results HTML. (Bare ?keyboard=X without the hidden
 * params returns no results, so the hidden params are required.)
 * The POST needs browser Referer/Origin headers — without them the server
 * closes the connection with no response. */
export async function searchReadNovel(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const body = new URLSearchParams({
    keyboard: q,
    show: "title,writer,byr",
    searchget: "1",
  }).toString();
  const res = await fetch(`${READNOVEL_ORIGIN}/e/search/index.php`, {
    method: "POST",
    headers: {
      ...DEFAULT_HEADERS,
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: `${READNOVEL_ORIGIN}/`,
      Origin: READNOVEL_ORIGIN,
    },
    body,
    redirect: "follow",
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`ReadNovel search failed: HTTP ${res.status}`);
  const html = await res.text();
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(/^\/novel\d+-([^/?#]+)\.html$/i);
    if (!m) continue;
    const slug = m[1];
    if (seen.has(slug)) continue;
    // The card holds a "New" badge span and the title in the cover <img>
    // alt (e.g. alt="Martial Peak"); the link text alone is just "New".
    // Prefer the img alt, else the link text with a leading "New" stripped.
    const imgAlt = (a.querySelector("img")?.getAttribute("alt") || "").trim();
    let title = imgAlt;
    if (!title) {
      title = (a.textContent || "").replace(/\s+/g, " ").trim();
      title = title.replace(/^New\s+/i, "").trim();
    }
    if (!title) continue;
    seen.add(slug);
    out.push({
      title,
      url: `${READNOVEL_ORIGIN}/novel${href.match(/^\/novel(\d+)-/i)?.[1] || ""}-${slug}.html`,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}
