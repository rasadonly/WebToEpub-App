// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, extractWithSelector, parseHtml, plainText, unwrapProxyUrl } from "../fetch/html.js";
import { sortChapterLinks } from "../fetch/generic.js";
import { getText, smartGetText } from "../fetch/http.js";

// --- NovelPing ---
// Laravel site. The novel page only renders the first 30 chapters; the
// full list comes from GET /ajax/chapter-archive?novelId=<slug> (verified:
// A Foodie Transmigrated into the Palace, all 1,648 chapters in one
// call). Chapter prose lives in .chr-c. Search is
// GET /ajax/search-novel?keyword=... (an HTML fragment of book links).
export const NOVELPING_ORIGIN = "https://novelping.com";

export const NOVELPING_AJAX = "https://novelping.com/ajax";

export function novelPingSlug(url) {
  const m = String(url || "").match(/\/book\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function tocNovelPing(url) {
  const slug = novelPingSlug(url);
  if (!slug)
    throw new Error("NovelPing: could not read the book slug from the URL");
  // The chapter-archive API is slow to answer (~5 s for a big book), so
  // allow a longer per-attempt timeout than the 7 s default. NOTE: the
  // response is an HTML fragment whose chapter links live inside
  // <template> elements, which linkedom's querySelectorAll does not
  // traverse — so extract the links with a regex on the raw HTML.
  const html = await smartGetText(
    `${NOVELPING_AJAX}/chapter-archive?novelId=${encodeURIComponent(slug)}`,
    15000,
    45000
  );
  const out = [];
  const seen = new Set();
  // Each chapter link is an <a> with a title="Chapter N: ..." attribute
  // (the visible text is nested in spans, so the title attribute is the
  // reliable source for the chapter title). Match EVERY anchor first,
  // then unwrap proxy-rewritten hrefs: the Lovable proxy percent-encodes
  // the real URL inside ?url=, so the literal /book/<slug>/chapter-
  // shape is absent from its HTML and a regex baked into the anchor
  // match finds 0 links there (verified: 0 matches on Lovable HTML vs
  // 1,625 on direct/CF-Worker HTML).
  const anchorRe = /<a[^>]*href="([^"]*)"[^>]*>/gi;
  // Not only /chapter-12-name: some books use /vol2-chapter6-name, or a name
  // alone. Whatever the archive lists below this book is a chapter of it.
  const book = `/book/${slug}/`;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const href = unwrapProxyUrl(m[1]);
    const abs = absoluteUrl(NOVELPING_ORIGIN, href);
    if (!abs.startsWith(NOVELPING_ORIGIN + book)) continue;
    const cm = abs.slice((NOVELPING_ORIGIN + book).length).match(/^chapter-(\d+)(?:-|$)/i);
    if (seen.has(abs)) continue;
    seen.add(abs);
    const titleAttr = m[0].match(/title="([^"]*)"/i);
    out.push({
      url: abs,
      title:
        (titleAttr ? plainText(titleAttr[1]) : "") || (cm ? `Chapter ${cm[1]}` : ""),
      ...(cm ? { _num: parseInt(cm[1], 10) } : {}),
    });
  }
  if (!out.length)
    throw new Error("NovelPing: no chapters found for this book");
  // Numbers start again in each volume, so only a plain list is sorted by them.
  if (out.some((c) => c._num === undefined)) return sortChapterLinks(out.map(({ url: u, title }) => ({ url: u, title })));
  out.sort((x, y) => x._num - y._num);
  return out;
}

export async function bodyNovelPing(url) {
  const doc = parseHtml(await getText(url));
  const content = extractWithSelector(doc, ".chr-c, #chapter");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("NovelPing: this chapter has no readable content");
  return content;
}
