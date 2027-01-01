// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { DEFAULT_HEADERS, PROXIES, buildUrl, getText, httpGet, isIncomplete, looksLikeChallenge, fetchPagesComplete } from "../fetch/http.js";

// --- Madara (WordPress manga/novel theme) family: admin-ajax chapter list ---
export async function tocMadara(url) {
  const base = url.split("?")[0].replace(/\/$/, "") + "/";
  const origin = new URL(url).origin;
  const pick = (h) => {
    const free = linksFrom(h, base, "li.wp-manga-chapter a:not([title])");
    return free.length ? free : linksFrom(h, base, "li.wp-manga-chapter a");
  };
  // 1. Modern theme: AJAX endpoint on the series URL. Some themes serve the
  // chapter list only to POST — a GET returns the book page itself (which
  // has no chapter list), so fall back to POST when GET yields nothing.
  const ajaxUrl = `${base}ajax/chapters/`;
  // Paginated variant (e.g. novelnice): the fragment announces "Page 1 of N"
  // and serves the remaining newest-first blocks at ?t={page}. Merge them all
  // before the caller's reverse. `request` loads one address as HTML.
  const loadList = async (request) => {
    const html = await request(ajaxUrl);
    const found = pick(html);
    if (!found.length) return found;
    let totalPages = parseInt(html.match(/Page\s*1\s*of\s*(\d+)/i)?.[1] || "1", 10);
    for (const m of html.matchAll(/data-page="(\d+)"/g)) totalPages = Math.max(totalPages, parseInt(m[1], 10));
    const pages = Array.from({ length: Math.min(totalPages, 400) - 1 }, (_, i) => i + 2);
    const blocks = await fetchPagesComplete(pages, 8, async (p) => {
      const more = await request(`${ajaxUrl}?t=${p}`);
      const links = pick(more);
      // Only a genuinely empty last page may end the list early.
      if (!links.length && (p < totalPages || looksLikeChallenge(more))) throw new Error("empty page");
      return links.length ? more : " ";
    });
    for (const b of blocks) found.push(...pick(b));
    return found;
  };
  const ajax = { "X-Requested-With": "XMLHttpRequest" };
  const routes = [
    async (url) => (await httpGet(url, ajax)).text(),
    ...PROXIES.map((proxy) => async (url) => {
      const res = await guardedFetch(buildUrl(proxy, url), {
        method: "POST",
        headers: { ...DEFAULT_HEADERS, ...ajax },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    }),
  ];
  let items = [];
  let incomplete = null;
  for (const route of routes) {
    try {
      items = await loadList(route);
      if (items.length) break;
    } catch (e) {
      if (isIncomplete(e)) incomplete = e; // another route may still load every page
    }
  }
  if (!items.length && incomplete) throw incomplete;
  // 2. Older theme: admin-ajax with the numeric post id.
  if (!items.length) {
    const html = await getText(base);
    items = pick(html);
    if (!items.length) {
      const postId = html.match(/manga_id["'\s:=]+(\d+)/)?.[1] || html.match(/postid-(\d+)/)?.[1];
      if (postId) {
        try {
          const res = await guardedFetch(`${origin}/wp-admin/admin-ajax.php`, {
            method: "POST",
            headers: {
              ...DEFAULT_HEADERS,
              "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
              "X-Requested-With": "XMLHttpRequest",
            },
            body: `action=manga_get_chapters&manga=${postId}`,
          });
          items = pick(await res.text());
        } catch {
          /* ignore */
        }
      }
    }
  }
  return dedupeByUrl(items).reverse();
}
