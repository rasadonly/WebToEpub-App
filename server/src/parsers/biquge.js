// Biquge.tw: the book page links its chapter list with a.chapterlist (the
// anchor itself — the old site config's "a.chapterlist a" matched nothing),
// and the list page holds div.booklist ul a (plugin BiqugetwParser.js).
// Chapters are #chaptercontent, split over pages joined by a#next_url
// hrefs containing "_".
//
// Verified 2 Jan 2027: every server route is Cloudflare-walled (direct and
// m./http 403 "Attention Required!", CF worker "Just a moment...", lovable
// 502, codetabs 521, allorigins hangs past 15 s). The generic path churned
// the full route ladder over the book page plus guessed /chapters, /toc
// candidates until the 120 s TOC-stream timeout. This parser makes one
// bounded fetch per page and then says so honestly (blocked), so the
// browser/plugin route — which works, the plugin exists — is what the
// user is pointed at instead of a two-minute hang.
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { incompleteError, smartGetText } from "../fetch/http.js";

export const BIQUGE_BLOCKED =
  "Biquge.tw blocks server-side fetching (Cloudflare) — open the book in your browser and use the WebToEpub plugin / live reader there instead.";

function blockedError() {
  return Object.assign(new Error(BIQUGE_BLOCKED), { blocked: true });
}

const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);

async function fetchPage(url) {
  try {
    return await smartGetText(url, 7000, 20000);
  } catch (e) {
    if (e?.status === 404) throw e;
    throw blockedError();
  }
}

export function biqugeChapters(html, pageUrl) {
  const doc = parseHtml(html);
  const seen = new Set();
  const items = [];
  for (const a of doc.querySelectorAll("div.booklist ul a[href]")) {
    const url = absoluteUrl(pageUrl, a.getAttribute("href") || "").split("#")[0];
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!url || !title || seen.has(url)) continue;
    seen.add(url);
    items.push({ url, title });
  }
  return items;
}

export async function tocBiquge(url) {
  const html = await fetchPage(url);
  // Pasted list page: the chapters are already here.
  const direct = biqugeChapters(html, url);
  if (direct.length) return direct;
  const tocHref = parseHtml(html).querySelector("a.chapterlist[href]")?.getAttribute("href");
  if (!tocHref) throw blockedError();
  const tocUrl = absoluteUrl(url, tocHref);
  const items = biqugeChapters(await fetchPage(tocUrl), tocUrl);
  if (!items.length) throw blockedError();
  return items;
}

export async function bodyBiquge(chapterUrl) {
  const parts = [];
  const seen = new Set();
  let url = chapterUrl;
  for (let page = 0; page < 20 && url && !seen.has(url); page++) {
    seen.add(url);
    let html;
    try {
      html = await fetchPage(url);
    } catch (e) {
      if (parts.length) throw incompleteError(`chapter: part ${page + 1} could not be loaded`, e);
      throw e;
    }
    const doc = parseHtml(html);
    const part = extractWithSelector(doc, "#chaptercontent");
    if (textLen(part) < 20) {
      if (parts.length) throw incompleteError(`chapter: part ${page + 1} could not be loaded`);
      throw blockedError();
    }
    parts.push(part);
    // Plugin rule: only a next link whose href contains "_" continues
    // this chapter; the plain next link is the next chapter.
    const next = [...doc.querySelectorAll("a#next_url[href]")]
      .map((a) => absoluteUrl(url, a.getAttribute("href") || ""))
      .filter((href) => href.includes("_"))
      .pop();
    url = next || null;
  }
  return parts.join("\n");
}
