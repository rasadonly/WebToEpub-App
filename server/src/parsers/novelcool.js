// NovelCool (novelcool.com).
//
// Diagnosis, 2 Jan 2027 — the site itself is down, not walled: its DNS
// delegation has been broken since 30 Dec 2026 (domain registered, no
// address in DNS; Google/Cloudflare DoH both SERVFAIL, "No Reachable
// Authority at delegation novelcool.com"). That is why production's
// Firecrawl route reported "Firecrawl scrape failed (HTTP 200)" in ~4 s
// for both step0 books: one diagnostic enhanced scrape (the exact
// openSession payload) returned success:false, error "DNS resolution
// failed for hostname www.novelcool.com", creditsUsed null — no session
// can open for a name that does not resolve, and no credits were spent.
// A basic scrape failed the same way. Until DNS returns there is no
// API/RSS/mobile route to find; the parser's job is to fail bounded and
// honestly (the blocked error lets fetcher.js try Firecrawl once, which
// now also fails fast), and to be gentle when the site comes back.
//
// When it was up: .chp-item a lists all chapters on the book page,
// newest-first — but since ~21 Dec 2026 the site server-side rewrites
// chapter hrefs to ad redirects (mechanismexplained.com/go/rds/...) on
// every egress we have, so the anchors carry no real URLs. The
// latest-chapter link survives, and each chapter page embeds both a
// catalogue of chapter links and clean pre_page/next_page JS vars.
// Order of routes below: real book-page hrefs, then the chapter-page
// catalogue (one fetch), then the pre_page chain — paced, because the
// site walls after ~25 fast fetches (22 Dec 2026), and deadline-bound
// with an incomplete error rather than a silently short list.
import { extractChapterFromHtml, textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { incompleteError, retryTocPage, smartGetText } from "../fetch/http.js";

const PAGE_TIMEOUT_MS = 8_000;
const PAGE_DEADLINE_MS = 20_000;
const CHAIN_PACE_MS = 1_200; // under the ~25-fast-fetches wall
const CHAIN_BUDGET_MS = 100_000;
const CHAPTER_BUDGET_MS = 60_000;
const CHAPTER_PACE_MS = 800;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHAPTER_HREF_RE = /novelcool\.com\/chapter\/[^"]+\/\d+\.html/i;

function chapterNumberOf(item) {
  const m = String(item.title || "").match(/chapter\s*(\d+(?:\.\d+)?)/i)
    || String(item.url || "").match(/chapter-(\d+(?:-\d+)?)/i);
  return m ? parseFloat(m[1].replace("-", ".")) : null;
}

/** Reading order for a newest-first (or unknown-order) list. */
function inReadingOrder(items) {
  const nums = items.map(chapterNumberOf).filter((n) => n !== null);
  if (nums.length >= 2 && nums[0] < nums[nums.length - 1]) return items; // already ascending
  return [...items].reverse(); // site lists newest-first
}

/** Chapter links from one page's catalogue block, deduped. */
function catalogueFrom(html, base) {
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  doc.querySelectorAll(
    ".chp-catalogue-m a[href], .chapter-catalogue a[href], .catalogue a[href], .chapter-item-list a[href]"
  ).forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (!CHAPTER_HREF_RE.test(href) && !/^\/chapter\/[^"]+\/\d+\.html/i.test(href)) return;
    const url = absoluteUrl(base, href);
    if (seen.has(url)) return;
    seen.add(url);
    const title = (a.getAttribute("title") || textOf(a)).trim();
    out.push({ url, title: title || decodeURIComponent(url.split("/").slice(-2)[0]).replace(/-/g, " ") });
  });
  return out;
}

export async function tocNovelCool(url, ctx = null) {
  const startedAt = Date.now();
  const clean = String(url).split("?")[0].replace(/\/$/, "");
  const isChapterUrl = /\/chapter\//i.test(clean);

  let titles = [];
  let anchor = isChapterUrl ? clean : null;
  if (!isChapterUrl) {
    const html = await smartGetText(clean, PAGE_TIMEOUT_MS, PAGE_DEADLINE_MS);
    const doc = parseHtml(html);
    const out = [];
    const seen = new Set();
    doc.querySelectorAll(".chp-item a[href], .chapter-item-list a[href]").forEach((a) => {
      const title = (a.getAttribute("title")
        || textOf(a.querySelector(".chapter-item-title"))
        || textOf(a)).trim();
      if (title) titles.push(title);
      const href = a.getAttribute("href") || "";
      if (!CHAPTER_HREF_RE.test(href) && !/^\/chapter\/[^"]+\/\d+\.html/i.test(href)) return;
      const abs = absoluteUrl(clean, href);
      if (seen.has(abs)) return;
      seen.add(abs);
      out.push({ url: abs, title });
    });
    // A complete real list needs no further fetches. A partial one
    // (some hrefs ad-wrapped) must not ship short — fall through.
    if (out.length && out.length >= titles.length) return inReadingOrder(out);
    const m = html.match(/href="(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+\.html)"/i);
    anchor = m ? m[1] : null;
    if (!anchor) {
      throw Object.assign(
        new Error("NovelCool: no chapter list found on that page — paste the book page address"),
        { restricted: true }
      );
    }
  }

  // One fetch of the latest chapter: its catalogue usually names every
  // chapter, which beats walking hundreds of pre_page links.
  const firstPage = await retryTocPage(
    () => smartGetText(anchor, PAGE_TIMEOUT_MS, PAGE_DEADLINE_MS),
    1
  );
  const catalogue = catalogueFrom(firstPage, anchor);
  const catNums = catalogue.map(chapterNumberOf).filter((n) => n !== null);
  const catalogueComplete = catalogue.length >= 2
    && (titles.length ? catalogue.length >= titles.length
      : catNums.length && Math.min(...catNums) <= 1);
  if (catalogueComplete) return inReadingOrder(catalogue);
  if (isChapterUrl && !titles.length) {
    // A lone chapter address with no complete catalogue: walking back
    // would silently drop every newer chapter.
    throw incompleteError("chapter list: paste the book page address so the full list can be read");
  }

  // Ad-wrapped hrefs and no usable catalogue: walk pre_page backwards
  // from the latest chapter, paced and deadline-bound. Sequential by
  // necessity; a partial walk is an error, never a short book.
  const budgetMs = Math.min(CHAIN_BUDGET_MS, ctx?.deadlineMs || CHAIN_BUDGET_MS);
  const cap = titles.length || 2000;
  const chain = [anchor];
  const seen = new Set(chain);
  let page = firstPage;
  let current = anchor;
  while (chain.length < cap) {
    const m = page.match(/pre_page\s*=\s*"(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+\.html)"/i);
    if (!m || seen.has(m[1])) break;
    if (Date.now() - startedAt > budgetMs) {
      throw incompleteError(
        `chapter list: only ${chain.length} of ${titles.length || "the"} chapters could be read in time`
      );
    }
    chain.push(m[1]);
    seen.add(m[1]);
    current = m[1];
    if (chain.length >= cap) break;
    page = await retryTocPage(async () => {
      await sleep(CHAIN_PACE_MS);
      return smartGetText(current, PAGE_TIMEOUT_MS, PAGE_DEADLINE_MS);
    }, chain.length);
  }
  if (!titles.length && chain.length >= cap) {
    const m = page.match(/pre_page\s*=\s*"(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+\.html)"/i);
    if (m && !seen.has(m[1])) {
      throw incompleteError(`chapter list: more than ${cap} chapters, past the walk cap`);
    }
  }
  if (titles.length && chain.length < titles.length) {
    // The chain ended (or looped) before the book page's own count:
    // never ship the short list.
    throw incompleteError(
      `chapter list: only ${chain.length} of ${titles.length} chapters could be read`
    );
  }
  chain.reverse();
  const orderedTitles = [...titles].reverse();
  return chain.map((u, i) => ({
    url: u,
    title: orderedTitles.length === chain.length
      ? orderedTitles[i]
      : decodeURIComponent(u.split("/").slice(-2)[0]).replace(/-/g, " "),
  }));
}

// NovelCool chapters paginate: next_page points at {id}-2.html, -3.html…
// for the same chapter. Merge all pages or every chapter is truncated.
// Bounded as a whole (60 s) and paced between sub-pages; a failed later
// page is an incomplete chapter, not a silently truncated one.
export async function bodyNovelCool(url) {
  const startedAt = Date.now();
  const parts = [];
  let current = url;
  const seen = new Set();
  for (let i = 0; i < 10 && current && !seen.has(current); i++) {
    seen.add(current);
    const left = CHAPTER_BUDGET_MS - (Date.now() - startedAt);
    if (left <= 0) {
      if (parts.length) throw incompleteError("chapter: its later pages could not be read in time");
      return "";
    }
    let rawHtml;
    try {
      if (i > 0) await sleep(CHAPTER_PACE_MS);
      rawHtml = await smartGetText(current, 15_000, Math.min(30_000, left));
    } catch (e) {
      if (parts.length) throw incompleteError("chapter: a later page could not be loaded", e);
      throw e;
    }
    const html = extractChapterFromHtml(rawHtml, current, "novelcool", "");
    if (html) parts.push(html);
    else if (!parts.length && /unlock (this )?chapter|premium chapter|vip chapter|log ?in to (read|continue)/i.test(rawHtml)) {
      // Premium exclusion: a lock wall is not prose.
      throw Object.assign(
        new Error("NovelCool: this chapter is premium/locked and cannot be read for free"),
        { lockedChapter: true }
      );
    }
    const m = rawHtml.match(/next_page\s*=\s*"(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+-\d+\.html)"/i);
    current = m ? m[1] : null;
  }
  return parts.join("\n");
}
