// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml, plainText } from "../fetch/html.js";
import { retryTocPage, smartGetText } from "../fetch/http.js";

export const READNOVEL_CHAIN_MAX_FETCHES = 2000;

export const READNOVEL_CHAIN_MAX_MS = 18_000;

export function readnovelNovelPrefix(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^(\/novel\d+-[^/?#]+?)(?:\.html)?$/i);
    if (!m) return null;
    return { origin: u.origin, prefix: m[1] };
  } catch {
    return null;
  }
}

export function readnovelChapterNumber(chapterUrl) {
  const m = String(chapterUrl || "").match(/\/chapter\d+-chapter-(\d+)(?:-|\.html|$)/i);
  return m ? parseInt(m[1], 10) : null;
}

export async function tocReadNovel(tocUrl) {
  const np = readnovelNovelPrefix(tocUrl);
  if (!np)
    throw new Error("ReadNovel: could not read the novel path from the URL");
  const novelPageUrl = `${np.origin}${np.prefix}.html`;
  const byNumber = new Map();
  const addChapter = (url, title) => {
    const n = readnovelChapterNumber(url);
    if (typeof n !== "number" || byNumber.has(n)) return;
    byNumber.set(n, {
      url: absoluteUrl(np.origin, url),
      title: (title || "").trim() || `Chapter ${n}`,
      _num: n,
    });
  };
  const firstHtml = await smartGetText(novelPageUrl, 15000, 45000);
  const firstDoc = parseHtml(firstHtml);
  for (const a of firstDoc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    if (!href.startsWith(np.prefix + "/chapter")) continue;
    addChapter(href, a.textContent);
  }
  // Walk the #next_chap chain from chapter 1 to fill in the middle, skipping
  // over runs the novel page already listed. A walk that cannot finish is an
  // error: the gap would otherwise go unnoticed.
  const runEnd = (n) => {
    while (byNumber.has(n + 1)) n++;
    return byNumber.get(n).url;
  };
  const startedAt = Date.now();
  let fetches = 0;
  let nextUrl = byNumber.has(1) ? runEnd(1) : "";
  const seenUrls = new Set([nextUrl]);
  while (nextUrl) {
    if (fetches >= READNOVEL_CHAIN_MAX_FETCHES || Date.now() - startedAt > READNOVEL_CHAIN_MAX_MS)
      throw new Error("Incomplete chapter list: this book is too long to list from this site in time");
    const url = nextUrl;
    const html = await retryTocPage(() => smartGetText(url, 15000, 45000), byNumber.size);
    fetches++;
    const href = parseHtml(html).querySelector("a#next_chap")?.getAttribute("href") || "";
    if (!href) break;
    nextUrl = absoluteUrl(np.origin, href);
    if (seenUrls.has(nextUrl)) break;
    seenUrls.add(nextUrl);
    addChapter(nextUrl, "");
    const n = readnovelChapterNumber(nextUrl);
    if (byNumber.get(n)?.url === nextUrl && !seenUrls.has(runEnd(n))) {
      nextUrl = runEnd(n);
      seenUrls.add(nextUrl);
    }
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("ReadNovel: no chapters found for this novel");
  return out;
}

export async function bodyReadNovel(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const container = doc.querySelector("div.chapter-content");
  if (!container)
    throw new Error("ReadNovel: this chapter has no readable content");
  const texts = [];
  for (const p of container.querySelectorAll("p")) {
    const t = (p.textContent || "").replace(/[\u200c\u200d\ufeff]/g, "").replace(/\u00a0/g, " ").trim();
    if (t) texts.push(t);
  }
  // Fall back to the container's raw text if it has no <p> children.
  if (!texts.length) {
    const t = (container.textContent || "").replace(/[\u200c\u200d\ufeff]/g, "").replace(/\u00a0/g, " ").trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("ReadNovel: this chapter has no readable content");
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

/** Novel meta for Read-Novel. The <title> is "<Title> - Read Novel" —
 * strip the suffix. No og: tags. Cover is /files/novel/<slug>.jpg.
 * Author is a[itemprop="author"]. */
export async function readnovelMeta(tocUrl) {
  const np = readnovelNovelPrefix(tocUrl);
  if (!np) return null;
  const html = await smartGetText(`${np.origin}${np.prefix}.html`, 15000, 45000);
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = plainText(titleTag);
  if (!raw) return null;
  const title = raw.replace(/\s*-\s*Read Novel\s*$/i, "").trim() || raw;
  const slug = np.prefix.replace(/^\/novel\d+-/i, "");
  const cover = `${np.origin}/files/novel/${slug}.jpg`;
  const doc = parseHtml(html);
  const author = (
    doc.querySelector('a[itemprop="author"]')?.textContent || ""
  ).trim();
  const description =
    (html.match(/name="description" content="([^"]*)"/i) || [])[1] || "";
  return {
    title,
    author,
    cover,
    description: plainText(description),
  };
}
