// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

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
  const m = String(chapterUrl || "").match(/\/chapter\d+-chapter-(\d+)-/i);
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
  // Walk the #next_chap chain from chapter 1 to fill in the middle.
  const ch1 = byNumber.get(1);
  if (ch1) {
    const startedAt = Date.now();
    let fetches = 0;
    let nextUrl = ch1.url;
    const seenUrls = new Set([nextUrl]);
    while (nextUrl && fetches < READNOVEL_CHAIN_MAX_FETCHES) {
      if (Date.now() - startedAt > READNOVEL_CHAIN_MAX_MS) break;
      let html = "";
      try {
        html = await smartGetText(nextUrl, 15000, 45000);
      } catch {
        break;
      }
      fetches++;
      const doc = parseHtml(html);
      const next = doc.querySelector("a#next_chap");
      const href = next?.getAttribute("href") || "";
      if (!href) break;
      const abs = absoluteUrl(np.origin, href);
      if (seenUrls.has(abs)) break;
      seenUrls.add(abs);
      addChapter(abs, "");
      nextUrl = abs;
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
    const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
    if (t) texts.push(t);
  }
  // Fall back to the container's raw text if it has no <p> children.
  if (!texts.length) {
    const t = (container.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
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
  const raw = titleTag.replace(/\s+/g, " ").trim();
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
    description: description.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim(),
  };
}
