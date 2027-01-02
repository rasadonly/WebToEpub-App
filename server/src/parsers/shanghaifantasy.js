// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getJson, getText, tocPaginated } from "../fetch/http.js";

// Locked chapters: the fiction API marks them with a `locked` boolean
// (filtered in tocShanghaiFantasy below), but the Firecrawl TOC fallback
// sweeps anchors out of rendered HTML, where no such field exists — a
// locked row's link would enter the list and ship as a stub/preview.
// No live HTML sample could be captured from this VM (direct fetch gets
// an empty reply), so this filter is conservative and marker-based, the
// same markers hiddenTocLinks already trusts for script rows: a
// locked/premium/paywall/vip/_password class token, a truthy
// data-locked/data-premium attribute, or a lock emoji / explicit
// locked/premium badge text on the anchor or its chapter row
// (li/tr). A chapter merely *titled* "The Locked Door" carries none of
// those and stays.
const LOCKED_CLASS_RE = /(^|[\s_-])(_password|lock|locked|premium|paywall|vip)([\s_-]|$)/i;
// Anchor text: a lock emoji, a bracketed marker, or a trailing marker
// word — not "locked" inside a chapter title ("The Locked Door").
const LOCKED_TEXT_RE = /🔒|🔐|[\[(](?:locked|premium|vip)[\])]|\b(?:locked|premium|vip)\s*$/i;
// A badge element beside the anchor: its whole short text is the marker.
const LOCKED_BADGE_RE = /🔒|🔐|\b(?:locked|premium|vip|paywall)\b/i;

function elementMarksLocked(el) {
  if (!el?.getAttribute) return false;
  if (LOCKED_CLASS_RE.test(el.getAttribute("class") || "")) return true;
  for (const attr of ["data-locked", "data-premium"]) {
    const v = el.getAttribute(attr);
    if (v !== null && !/^(?:false|0|no)$/i.test(v.trim())) return true;
  }
  return false;
}

/**
 * Drop swept TOC items whose anchor or chapter row in `doc` is marked
 * locked/premium. `items` is [{url, title}] from heuristicTocLinks;
 * matching is by absolute URL, hash/trailing-slash-insensitive.
 */
export function filterShanghaiLockedLinks(doc, items, pageUrl) {
  const norm = (u) => String(u || "").split("#")[0].replace(/\/$/, "");
  const locked = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const row = a.closest?.("li, tr");
    const badge = row
      ? [...row.querySelectorAll("*")].some((el) => {
          if (el === a || a.contains?.(el)) return false;
          if (elementMarksLocked(el)) return true;
          const text = (el.textContent || "").trim();
          return text.length <= 24 && LOCKED_BADGE_RE.test(text);
        })
      : false;
    if (
      elementMarksLocked(a) || elementMarksLocked(row) || badge
      || LOCKED_TEXT_RE.test(a.textContent || "")
    ) {
      locked.add(norm(absoluteUrl(pageUrl, a.getAttribute("href"))));
    }
  });
  if (!locked.size) return items;
  return (items || []).filter((i) => !locked.has(norm(i.url)));
}

export async function tocShanghaiFantasy(url, ctx = null) {
  let html = await getText(url);
  let cat = html.match(/data-cat=["']?(\d+)/i)?.[1];
  if (!cat) {
    const novel = html.match(/href=["'](https?:\/\/shanghaifantasy\.com\/novel\/[^"']+)["']/i)?.[1];
    if (novel) {
      html = await getText(novel);
      cat = html.match(/data-cat=["']?(\d+)/i)?.[1];
    }
  }
  if (!cat) throw new Error("Shanghai Fantasy: chapter list id not found");
  const loadPage = (page) => getJson(
    `https://shanghaifantasy.com/wp-json/fiction/v1/chapters?category=${cat}&order=asc&page=${page}&per_page=100`
  );
  const collect = (json) => ({
    rawCount: Array.isArray(json) ? json.length : 0,
    items: (Array.isArray(json) ? json : [])
      .filter((c) => c && c.permalink && !c.locked)
      .map((c) => ({ url: c.permalink, title: String(c.title || "").trim() })),
  });
  const first = await loadPage(1);
  if (!Array.isArray(first) || !first.length) return [];
  // Rate wall at ~14 req/min: 2 lanes (httpGet throttle spacing still
  // applies), speculative batches stop at the first short page.
  const out = first.length < 100 ? collect(first).items : await tocPaginated({
    ctx, host: "shanghaifantasy.com", firstItems: collect(first).items,
    maxPages: 100, concurrency: 2, pageSize: 100, loadPage, collect,
  });
  return dedupeByUrl(out);
}

export async function bodyShanghaiFantasy(url) {
  const doc = parseHtml(await getText(url));
  doc.querySelectorAll(".patreon1, nav, button, template, #comments, footer, .hideme, .ai-viewports, .code-block, script, ins").forEach((e) => e.remove());
  return extractWithSelector(doc, "div.contenta, body > div.flex, article");
}
