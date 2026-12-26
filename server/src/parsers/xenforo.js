// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText, retryTocPage, smartGetText } from "../fetch/http.js";

// --- XenForo threadmarks (SpaceBattles, althistory.com, alternatehistory.com) ---
// Threadmark index: <thread>/threadmarks, 25/page. ?per_page=200 is
// honored (cap 200), so fetch that first, then walk ?page=N past 200.
// Only real threadmark links are kept (href must contain /threads/ AND
// post-): the .structItem-title selector also catches award-badge links
// (e.g. /awards/award/13/) on some threads. Chapter URLs keep their
// #post-N fragment — bodyXenForo uses it to target the exact post.
export async function tocXenForo(url) {
  const u = new URL(url);
  const base = u.origin;
  // Thread segment is "{slug}.{id}" or a bare "{id}" (both forms occur in
  // the wild; XenForo serves the threadmark index under either).
  const threadMatch = u.pathname.match(/^(.*\/threads\/[^/]+)/);
  const seg = threadMatch ? threadMatch[1].split("/").pop() : "";
  if (!threadMatch || (!/^\d+$/.test(seg) && !/\.\d+$/.test(seg))) {
    throw new Error("XenForo: no thread id in URL");
  }
  // The threadmark index hangs off the thread path itself; deriving it from
  // the input URL keeps any path prefix (e.g. alternatehistory.com/forum).
  const readerUrl = `${base}${threadMatch[1]}/threadmarks`;
  const byPost = new Map();
  const collect = (html) => {
    let added = 0;
    parseHtml(html)
      .querySelectorAll(".structItem--threadmark .structItem-title a[href]")
      .forEach((a) => {
        const href = absoluteUrl(readerUrl, a.getAttribute("href") || "");
        if (!href.includes("/threads/") || !href.includes("post-")) return;
        const pm = href.match(/post-(\d+)/);
        if (!pm || byPost.has(pm[1])) return;
        byPost.set(pm[1], { url: href, title: textOf(a) || `Post ${pm[1]}` });
        added++;
      });
    return added;
  };
  // First page at per_page=200 covers threads up to 200 threadmarks.
  let page = 1;
  let added = collect(await getText(`${readerUrl}?per_page=200`));
  // Past 200, walk per_page=200 pages until one adds nothing new.
  while (added >= 200) {
    page++;
    if (page > 50) break; // sanity cap: 10,000 threadmarks
    added = collect(await retryTocPage(() => getText(`${readerUrl}?per_page=200&page=${page}`).catch((e) => {
      if (e?.status === 404) return ""; // past the last page
      throw e;
    }), byPost.size));
    if (!added) break;
  }
  if (!byPost.size) throw new Error("XenForo: no threadmarks found");
  return [...byPost.values()];
}

// Chapter body: target the exact post the threadmark points at. A thread
// page holds 16–25 posts, so first-match .bbWrapper returns the WRONG post
// (the previous chapter, an OP notice, or a commenter post) most of the
// time. Never fall back to first .bbWrapper — fail honestly instead.
export async function bodyXenForo(chapterUrl) {
  const pm = String(chapterUrl).match(/post-(\d+)/);
  if (!pm) throw new Error("XenForo: no post id in chapter URL");
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const html = extractWithSelector(doc, `#js-post-${pm[1]} .bbWrapper`);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error(`XenForo: post ${pm[1]} not found on the thread page`);
  }
  return html;
}
