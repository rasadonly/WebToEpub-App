// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { fetchPagesComplete, smartGetText } from "../fetch/http.js";

// --- WuxiaDreams (wuxiadreams.com): an Astro site (CF-fronted but not
// blocking; free, no login).
//   Novel page: /novel/<slug> — "Chapters" list, 100/page, paginated as
//     /novel/<slug>?page=N. Chapter links href="/novel/<slug>/chapter-<N>".
//   Chapter URL: /novel/<slug>/chapter-<N>.
//   Chapter prose: <p class="whitespace-pre-wrap"> (91 paragraphs,
//     10,906 chars on ch. 1).
//   Search: GET /novels?q=<query> (/search 404s).
//   Title: "<Title> (novel)" — strip the " (novel)" suffix.
// Verified live on Shadow Slave (2720 chapters / 28 pages).
export const WUXIADREAMS_ORIGIN = "https://wuxiadreams.com";

export function wuxiadreamsNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function tocWuxiadreams(tocUrl) {
  const slug = wuxiadreamsNovelSlug(tocUrl);
  if (!slug)
    throw new Error("WuxiaDreams: could not read the novel slug from the URL");
  const base = `${WUXIADREAMS_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const collect = (doc) => {
    const out = [];
    for (const a of doc.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") || "";
      const m = href.match(
        new RegExp(`/novel/${slug}/chapter-(\\d+)(?:[/?#]|$)`, "i")
      );
      if (!m) continue;
      const n = parseInt(m[1], 10);
      // The link holds the title in a <span> plus a date/word-count row;
      // take the title span so the chapter title is clean.
      const title = (
        a.querySelector("span")?.textContent ||
        a.textContent ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      out.push({
        url: absoluteUrl(WUXIADREAMS_ORIGIN, href),
        title: title || `Chapter ${n}`,
        _num: n,
      });
    }
    return out;
  };
  const firstHtml = await smartGetText(base, 15000, 45000);
  // Max page from pagination links (?page=N).
  let maxPage = 1;
  for (const m of firstHtml.matchAll(/[?&]page=(\d+)/g)) {
    maxPage = Math.max(maxPage, parseInt(m[1], 10));
  }
  const byNumber = new Map();
  for (const c of collect(parseHtml(firstHtml))) {
    if (!byNumber.has(c._num)) byNumber.set(c._num, c);
  }
  if (maxPage > 1) {
    const pageUrls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) pageUrls.push(`${base}?page=${p}`);
    const htmls = await fetchPagesComplete(pageUrls, 4, (u) => smartGetText(u, 15000, 45000));
    for (const html of htmls) {
      if (!html) continue;
      for (const c of collect(parseHtml(html))) {
        if (!byNumber.has(c._num)) byNumber.set(c._num, c);
      }
    }
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("WuxiaDreams: no chapters found for this novel");
  return out;
}

export async function bodyWuxiadreams(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const texts = [];
  for (const p of doc.querySelectorAll("p.whitespace-pre-wrap")) {
    const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("WuxiaDreams: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Search wuxiadreams.com's catalogue: GET /novels?q=<query> (/search 404s). */

/** Novel meta for WuxiaDreams. The page <title>/og:title is
 * "<Title> (novel)" — strip the " (novel)" suffix. */
export async function wuxiadreamsMeta(tocUrl) {
  const html = await smartGetText(tocUrl, 15000, 45000);
  const ogTitle =
    (html.match(/property="og:title" content="([^"]*)"/) || [])[1] || "";
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = (ogTitle || titleTag).replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const title = raw.replace(/\s*\(novel\)\s*$/i, "").trim() || raw;
  const cover =
    (html.match(/property="og:image" content="([^"]*)"/) || [])[1] || "";
  const description =
    (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
  const doc = parseHtml(html);
  // The author is a link to /author/<slug> next to an "Author:" label.
  // It holds the display name in a <span> plus the username in parens in
  // a second <span>; take the first span only.
  const authorLink = doc.querySelector('a[href^="/author/"]');
  const author = (
    authorLink?.querySelector("span")?.textContent ||
    authorLink?.textContent ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  return {
    title,
    author,
    cover,
    description: description.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim(),
  };
}
