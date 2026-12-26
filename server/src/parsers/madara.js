// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { DEFAULT_HEADERS, PROXIES, buildUrl, getText, httpGet, looksLikeChallenge, retryTocPage } from "../fetch/http.js";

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
  let items = [];
  const ajaxUrl = `${base}ajax/chapters/`;
  try {
    const res = await httpGet(ajaxUrl, { "X-Requested-With": "XMLHttpRequest" });
    items = pick(await res.text());
  } catch {
    /* fall through */
  }
  if (!items.length) {
    let incomplete = false;
    for (const proxy of PROXIES) {
      try {
        const res = await guardedFetch(buildUrl(proxy, ajaxUrl), {
          method: "POST",
          headers: { ...DEFAULT_HEADERS, "X-Requested-With": "XMLHttpRequest" },
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) continue;
        const frag = await res.text();
        const found = pick(frag);
        if (!found.length) continue;
        // Paginated variant (e.g. novelnice): the fragment announces
        // "Page 1 of N" and serves the remaining newest-first blocks via
        // POST ?t={page}. Merge them all before the caller's reverse.
        let totalPages = parseInt(frag.match(/Page\s*1\s*of\s*(\d+)/i)?.[1] || '1', 10);
        for (const m of frag.matchAll(/data-page="(\d+)"/g)) totalPages = Math.max(totalPages, parseInt(m[1], 10));
        incomplete = true; // until every page of this route has loaded
        for (let p = 2; p <= Math.min(totalPages, 400); p++) {
          const more = await retryTocPage(async () => {
            const r2 = await guardedFetch(buildUrl(proxy, `${ajaxUrl}?t=${p}`), {
              method: "POST",
              headers: { ...DEFAULT_HEADERS, "X-Requested-With": "XMLHttpRequest" },
              signal: AbortSignal.timeout(30000),
            });
            if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
            const html = await r2.text();
            const links = pick(html);
            // Only a genuinely empty last page may end the list early.
            if (!links.length && (p < totalPages || looksLikeChallenge(html))) throw new Error("empty page");
            return links;
          }, found.length);
          found.push(...more);
        }
        incomplete = false;
        items = found;
        break;
      } catch {
        /* try next route */
      }
    }
    if (incomplete) throw new Error("Incomplete chapter list: a page could not be loaded on any route — please try again");
  }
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
