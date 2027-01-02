// wuxiasky.net only (Fictioneer theme). The story page already lists
// every chapter in reading order, but as a generic host it was fetched
// twice before the reader saw anything — once by the blog-contents
// probe, once by the generic TOC — with ajax/candidate probing in
// between (33-42 s first batch in production, 2 Jan 2027). Fetch the
// story page once, emit the opening chapters in final order at once,
// and return the same complete list the generic path returned,
// including its main-page-first entry (129 for Iron-Blooded Teacher:
// the story page, then Title, Info, Chapters 1-126). Locked/future
// chapters stay out, exactly as the generic Fictioneer selector had
// it. Pacing is untouched: the fetch still goes through the shared
// smartGetText route ladder/throttle. A page without the theme list
// returns [] so the generic path decides as before.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

export async function tocWuxiasky(url, ctx = null) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  if (u.hostname.toLowerCase().replace(/^www\./, "") !== "wuxiasky.net") return [];
  if (!/^\/story\/[^/]+\/?$/.test(u.pathname)) return [];

  const doc = parseHtml(await smartGetText(url, 15000, 45000));
  const chapters = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll(
    ".story__chapters li.chapter-group__list-item:not(._password):not(._future) > a[href]")) {
    const link = absoluteUrl(url, a.getAttribute("href"));
    let host = "";
    try { host = new URL(link).hostname.toLowerCase().replace(/^www\./, ""); } catch { /* invalid below */ }
    if (host !== "wuxiasky.net" || seen.has(link)) continue;
    seen.add(link);
    chapters.push({ url: link, title: (a.textContent || "").replace(/\s+/g, " ").trim() });
  }
  if (chapters.length < 3) return [];

  const items = [{ url, title: "" }, ...chapters];
  try { ctx?.emit?.(items, { pagesDone: 1, pagesTotal: 1 }); } catch { /* preview only */ }
  return items;
}
