// Fiction.live (fiction.live): free, no-login quest fiction (verified
// 31 Dec 2026 on "A Colorful Life (Worm/Pokemon)": direct 200, no
// premium/login markers). Every story page is server-rendered with the
// full chapter list in nav.server-toc plus nav.server-appendices, and
// chapter 1 is the story home page itself (/stories/<slug>/<id>/home).
// Chapter URLs are /stories/<slug>/<id>/<chapterSlug>/<chapterId>.
// A chapter body is split into article.chapter segments, each holding
// a .chapterContent; reader polls (article.chapter.choice) and reader
// posts (article.chapter.readerPost) are interleaved and must be
// stripped — only plain article.chapter segments are prose.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

const STORY_RE = /^\/stories\/([^/]+)\/([^/]+)(?:\/|$)/;

export function fictionLiveChapters(html, tocUrl) {
  const doc = parseHtml(html);
  const base = new URL(tocUrl);
  const m = base.pathname.match(STORY_RE);
  if (!m) return [];
  const [, slug, storyId] = m;
  const prefix = `/stories/${slug}/${storyId}/`;
  const seen = new Set();
  const items = [];
  // Chapter 1 lives on the home page and is not linked from the TOC nav.
  const homeUrl = new URL(`${prefix}home`, base.origin).href;
  const firstSeg = doc.querySelector(
    "article.chapter:not(.choice):not(.readerPost):not(.chapterTitle) .chapterContent"
  );
  const firstText = (firstSeg?.textContent || "").replace(/\s+/g, " ").trim();
  const titleMatch = firstText.match(/^Chapter\s+1\s*[:.\-–—]\s*([^.]{1,120})/i);
  items.push({
    url: homeUrl,
    title: titleMatch ? `1. ${titleMatch[1].trim()}` : "Chapter 1",
  });
  seen.add(homeUrl);
  for (const nav of ["nav.server-toc", "nav.server-appendices"]) {
    for (const a of doc.querySelectorAll(`${nav} a[href]`)) {
      let url;
      try {
        url = new URL(a.getAttribute("href"), base.origin);
      } catch {
        continue;
      }
      // Chapter/appendix rows only: /stories/<slug>/<id>/<slug>/<id>.
      if (!url.pathname.startsWith(prefix)) continue;
      const rest = url.pathname.slice(prefix.length).split("/").filter(Boolean);
      if (rest.length !== 2) continue;
      url.hash = "";
      url.search = "";
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      const title = (a.textContent || "").replace(/\s+/g, " ").trim();
      items.push({ url: url.href, title: title || rest[0].replace(/-/g, " ") });
    }
  }
  return items;
}

export async function tocFictionLive(tocUrl) {
  return fictionLiveChapters(await smartGetText(tocUrl, 20000, 60000), tocUrl);
}

export function fictionLiveBody(html) {
  const doc = parseHtml(html);
  const segments = [
    ...doc.querySelectorAll(
      "article.chapter:not(.choice):not(.readerPost):not(.chapterTitle) .chapterContent"
    ),
  ];
  return segments.map((el) => el.innerHTML).join("\n");
}

export async function bodyFictionLive(chapterUrl) {
  return fictionLiveBody(await smartGetText(chapterUrl, 20000, 60000));
}
