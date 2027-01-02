// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- MuBooks (mubooks.com): a Next.js App Router site (free, no login).
// Since the 2 Jan 2027 full-408 check it answers datacenter routes with
// a Cloudflare firewall block ("Attention Required!") — novel, chapter,
// /browse?q=, /api/*, /feed, /rss.xml and amp spellings, direct and
// through the public proxies; robots.txt is the only public route that
// answers and it carries no catalogue. There is no public API/RSS/
// mobile route around the wall, so a walled fetch fails bounded and
// honest (blocked) below; the parsing itself is unchanged for any
// route that does answer (peer/browser).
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

const walled = (cause) =>
  Object.assign(
    new Error(
      "MuBooks is blocking server requests behind a Cloudflare " +
        "firewall on every route, so this book cannot be converted " +
        "server-side right now. Open it in your browser to read it there."
    ),
    { blocked: true, cause }
  );

/** Bounded fetch that turns a bot wall into the honest error above. */
export async function mubooksFetch(url) {
  try {
    return await smartGetText(url, 7000, 20000);
  } catch (e) {
    if (e?.status === 404) throw e;
    // Wall, deadline or route failure: one bounded attempt, then the
    // honest error (the biquge precedent for CF-walled hosts).
    throw walled(e);
  }
}

export function mubooksNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function tocMubooks(tocUrl) {
  const slug = mubooksNovelSlug(tocUrl);
  if (!slug)
    throw new Error("MuBooks: could not read the novel slug from the URL");
  const base = `${MUBOOKS_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const doc = parseHtml(await mubooksFetch(base));
  const byNumber = new Map();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(
      new RegExp(`/novel/${slug}/(\\d+)(?:[/?#]|$)`, "i")
    );
    if (!m) continue;
    // Premium/locked chapters are excluded, never shipped as stubs:
    // a lock marker on the link itself (class/data attribute) or a
    // lock glyph in its label. A chapter merely titled with the word
    // "locked" has no marker and stays.
    const marker = `${a.getAttribute("class") || ""} ${a.hasAttribute("data-locked") ? "locked" : ""} ${a.hasAttribute("data-premium") ? "premium" : ""}`;
    if (/\b(locked|premium|paywall)\b/i.test(marker) || /🔒|🔐/.test(a.textContent || "")) continue;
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

const cleanText = (s) =>
  String(s || "").replace(/\u00a0/g, " ").replace(/[\u200b-\u200d\ufeff]/g, "").trim();

/** Text of an RSC node: a string, a list of nodes, or ["$",tag,key,props]. */
function rscText(node) {
  // A leading "$" marks a reference; a literal one is sent as "$$".
  if (typeof node === "string")
    return node.startsWith("$") ? (node.startsWith("$$") ? node.slice(1) : "") : node;
  if (typeof node === "number") return String(node);
  if (!Array.isArray(node)) return "";
  if (node[0] === "$") return node[1] === "br" ? " " : rscText(node[3]?.children);
  return node.map(rscText).join("");
}

/** The JSON array starting at `start`, or null when it is cut off or invalid. */
function jsonArrayAt(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Extract chapter prose from a Next.js App Router (RSC) chapter page.
 * The static <article> holds only paragraph 1; the rest streams in
 * self.__next_f.push([1,"..."]) payloads. Each payload is a JSON string;
 * decode it, then pull the ["$","p",key,{"children":...}] paragraphs.
 * Prose paragraphs have no other props, unlike the styled page chrome. */
export function mubooksRscParagraphs(html) {
  const texts = [];
  for (const m of String(html || "").matchAll(
    /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g
  )) {
    let decoded = "";
    try {
      decoded = JSON.parse(`"${m[1]}"`);
    } catch {
      continue;
    }
    for (const pm of decoded.matchAll(/\["\$","p",[^,]+,\{"children":/g)) {
      const props = jsonArrayAt(decoded, pm.index)?.[3];
      if (!props || Object.keys(props).length !== 1) continue;
      const t = cleanText(rscText(props.children));
      if (t) texts.push(t);
    }
  }
  // Repeated lines are part of the story; only a whole second copy is not.
  const half = texts.length / 2;
  if (half > 1 && Number.isInteger(half) && texts.slice(0, half).every((t, i) => t === texts[half + i]))
    return texts.slice(0, half);
  return texts;
}

export async function bodyMubooks(chapterUrl) {
  const html = await mubooksFetch(chapterUrl);
  let texts = mubooksRscParagraphs(html);
  if (!texts.length) {
    // Fallback: the static <article> (usually just paragraph 1).
    const doc = parseHtml(html);
    for (const p of doc.querySelectorAll("article p")) {
      const t = cleanText(p.textContent);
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
  const html = await mubooksFetch(tocUrl);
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
