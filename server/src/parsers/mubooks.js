// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- MuBooks (mubooks.com): a Next.js App Router site (CF present but not
// blocking; free, no login).
//   Novel page: /novel/<slug> — the chapter list is plain
//     <a href="/novel/<slug>/<N>"> links on the novel page itself.
//   Chapter URL: /novel/<slug>/<number>.
//   Chapter prose: DEDICATED RSC parsing is required — the static HTML
//     <article> holds only paragraph 1; the rest streams in Next.js RSC
//     <script> payloads (self.__next_f.push([1,"..."])). Each payload is a
//     JSON string; JSON-decode it, then extract the
//     ["$","p",<key>,{"children":"<text>"}] paragraph children.
//     (Verified: ch. 1 yields ~105 paragraphs / ~26,700 chars.)
//   Search: GET /browse?q=<query> (/search 404s). Matches by title.
//   Title: "<Title> - Free Ongoing Web Novel | MuBooks" /
//     og:title "<Title> — MuBooks" — strip the suffix.
//   Author: embedded in og:description ("<Author>'s ongoing ... novel").
// Verified live on Qin Di (15 chapters).
export const MUBOOKS_ORIGIN = "https://mubooks.com";

export function mubooksNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function tocMubooks(tocUrl) {
  const slug = mubooksNovelSlug(tocUrl);
  if (!slug)
    throw new Error("MuBooks: could not read the novel slug from the URL");
  const base = `${MUBOOKS_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const doc = parseHtml(await smartGetText(base, 15000, 45000));
  const byNumber = new Map();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(
      new RegExp(`/novel/${slug}/(\\d+)(?:[/?#]|$)`, "i")
    );
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (byNumber.has(n)) continue;
    // The first link's text is a generic "Start reading" button; use
    // "Chapter N" for generic labels.
    const rawTitle = (a.textContent || "").replace(/\s+/g, " ").trim();
    const title =
      rawTitle && !/^(start reading|read now|read)$/i.test(rawTitle)
        ? rawTitle
        : `Chapter ${n}`;
    byNumber.set(n, {
      url: absoluteUrl(MUBOOKS_ORIGIN, href),
      title,
      _num: n,
    });
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("MuBooks: no chapters found for this novel");
  return out;
}

/** Extract chapter prose from a Next.js App Router (RSC) chapter page.
 * The static <article> holds only paragraph 1; the rest streams in
 * self.__next_f.push([1,"..."]) payloads. Each payload is a JSON string;
 * decode it, then pull the ["$","p",key,{"children":"..."}] paragraphs. */
export function mubooksRscParagraphs(html) {
  const texts = [];
  const seen = new Set();
  for (const m of String(html || "").matchAll(
    /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g
  )) {
    let decoded = "";
    try {
      decoded = JSON.parse(`"${m[1]}"`);
    } catch {
      continue;
    }
    for (const pm of decoded.matchAll(
      /\["\$","p",[^,]+,\{"children":"((?:[^"\\]|\\.)*)"\}\]/g
    )) {
      let t = "";
      try {
        t = JSON.parse(`"${pm[1]}"`);
      } catch {
        t = pm[1];
      }
      t = String(t || "")
        .replace(/[ ‌‍﻿]/g, "")
        .trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      texts.push(t);
    }
  }
  return texts;
}

export async function bodyMubooks(chapterUrl) {
  const html = await smartGetText(chapterUrl, 15000, 45000);
  let texts = mubooksRscParagraphs(html);
  if (!texts.length) {
    // Fallback: the static <article> (usually just paragraph 1).
    const doc = parseHtml(html);
    for (const p of doc.querySelectorAll("article p")) {
      const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
      if (t) texts.push(t);
    }
  }
  if (!texts.length)
    throw new Error("MuBooks: this chapter has no readable content");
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

/** Novel meta for MuBooks. The <title> is
 * "<Title> - Free Ongoing Web Novel | MuBooks" and og:title is
 * "<Title> — MuBooks" — strip the suffix. The author is embedded in
 * og:description ("<Author>'s ongoing ... web novel"). */
export async function mubooksMeta(tocUrl) {
  const html = await smartGetText(tocUrl, 15000, 45000);
  const ogTitle =
    (html.match(/property="og:title" content="([^"]*)"/) || [])[1] || "";
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = (ogTitle || titleTag).replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const title = raw
    .replace(/\s*[—-]\s*(MuBooks|Free Ongoing Web Novel.*)$/i, "")
    .trim() || raw;
  const cover =
    (html.match(/property="og:image" content="([^"]*)"/) || [])[1] || "";
  const ogDesc =
    (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
  const description = ogDesc
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .trim();
  let author = "";
  const am = description.match(/^(.+?)'s ongoing\b/);
  if (am) author = am[1].trim();
  return { title, author, cover, description };
}
