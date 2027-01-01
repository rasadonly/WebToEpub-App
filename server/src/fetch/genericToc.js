// Chapter list for sites without a parser of their own: site-config or common
// selectors, then link shapes, then AI-suggested selectors, then the Madara
// theme's list. Whatever wins, all of its pages are read, or the list fails:
// a reader must never get part of a book without knowing.
import { aiEnabled, aiFilterChapterLinks, aiTocSelectors } from "../aiParser.js";
import { tocMadara } from "../parsers/madara.js";
import { recordTocAiFilter } from "../telemetry.js";
import {
  bookSlug, chapterNumber, CHAPTERISH_RE, collectTocLinks, heuristicTocLinks, hiddenTocLinks, linkShape, sortChapterLinks, textOf, tocPageLike, tocPages, tocSetScore, withNeighbours,
} from "./generic.js";
import { absoluteUrl, parseHtml } from "./html.js";
import { fetchPagesComplete, getText, incompleteError, isIncomplete, looksLikeChallenge, mapPool, smartGetText } from "./http.js";

const COMMON_SELECTORS = [
  "ul.chapter-list a", ".chapter-list a", "#chapterlist a", "#list a", ".listchapter a", "#chapters a",
  ".eplister li > a", // the MangaStream theme
  // The Fictioneer theme, without the chapters it marks as locked or to come.
  ".story__chapters li.chapter-group__list-item:not(._password):not(._future) > a",
];
const STRONG = 10; // ~5 chapter-like links: good enough to stop digging
const MAX_PAGES = 1000;

const within = (promise, ms, fallback) =>
  Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]);
const normUrl = (u) => String(u || "").split("#")[0].replace(/\/$/, "");
const chapterish = (i) => CHAPTERISH_RE.test(i.url) || CHAPTERISH_RE.test(i.title || "");

const NAMED_NUMBER = /(?:^|[^a-z])(?:chapter|chap|episode|ch)[-_/. ]{0,2}(\d+)(?!\d)|第\s*(\d+)\s*[章节節話话回]/i;
/** The number a chapter gives itself ("Chapter 12", /chapter-12), or null.
 *  The title counts first: numbers in addresses are often database ids. */
function namedNumber({ url, title }) {
  const m = NAMED_NUMBER.exec(title || "") || NAMED_NUMBER.exec(new URL(url).pathname);
  return m ? Number(m[1] || m[2]) : null;
}

/** How many chapters the list should have, going by its highest numbers, when
 *  that is far more than were found; otherwise 0. */
export function expectedCount(items) {
  const numbers = items.map(namedNumber).filter((n) => n !== null).sort((x, y) => x - y);
  if (numbers.length < items.length * 0.6 || numbers.length < 3) return 0;
  // In a long list not the very highest: one odd title must not make it look short.
  const span = numbers[Math.floor((numbers.length - 1) * (numbers.length > 200 ? 0.95 : 1))] - numbers[0] + 1;
  return span <= 20_000 && span > items.length * 1.5 + 5 ? span : 0;
}

/** A list that starts at chapter 30, or jumps from 10 to 1,600, is usually the
 *  book page's box of first and latest chapters. */
function looksPartial(items) {
  const numbers = items.map(chapterNumber).filter((n) => n !== null);
  return (numbers.length >= items.length * 0.6 && Math.min(...numbers) > 2) || expectedCount(items) > 0;
}

const LIST_LINK = /^(?:点击阅读|(?:查看)?(?:全部|所有|更多)?章[节節](?:目[录錄]|列表)?|目[录錄])$|^(?:(?:view|see|show|read|browse)\s+)?(?:(?:all|full|complete)\s+)?(?:[\d,.]+\s+)?(?:chapters|chapters? (?:list|index)|table of contents|contents|toc|catalog(?:ue)?|index)\s*(?:\(\s*[\d,.]+\s*(?:chapters?)?\s*\))?\s*[→»>]*$/i;

/** Links called "All chapters", "Catalogue (120 Chapters)"… that stay on this
 *  book: its name or its number is in their address. */
function listPageLinks(doc, pageUrl) {
  const names = [bookSlug(pageUrl), ...(new URL(pageUrl).pathname.match(/\d{4,}/g) || [])].filter(Boolean);
  const out = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    if (!LIST_LINK.test(textOf(a).replace(/^[([（]|[)\]）]$/g, "").replace(/^\s*查看/, "")) && !LIST_LINK.test(textOf(a))) continue;
    const url = absoluteUrl(pageUrl, a.getAttribute("href"));
    if (/^https?:/.test(url) && names.some((n) => url.includes(n)) && normUrl(url) !== normUrl(pageUrl)) out.add(normUrl(url));
  }
  return [...out].slice(0, 2);
}

/** Chapter links that a page carries only in its scripts (React and similar). */
function scriptLinks(html, pageUrl, known) {
  const slug = bookSlug(pageUrl);
  const shapes = new Set(known.map((i) => linkShape(i.url)));
  const site = new URL(pageUrl).origin;
  const out = new Map(known.map((i) => [i.url, i]));
  for (const [, path] of html.replace(/\\u002F|\\+\//gi, "/").matchAll(/["'\\]((?:https?:\/\/[^"'\\\s<>/]+)?\/[^"'\\\s<>]{3,250})["'\\]/g)) {
    let url;
    try { url = new URL(path, pageUrl); } catch { continue; }
    if (url.origin !== site || out.has(url.href)) continue;
    const alike = shapes.size ? shapes.has(linkShape(url.href)) : slug && url.href.includes(slug) && CHAPTERISH_RE.test(url.href);
    if (alike && !tocPageLike(url.href)) out.set(url.href, { url: url.href, title: "" });
  }
  return [...out.values()];
}

/** The list that a page loads on its own: from an address in its scripts that
 *  names chapters, or from where the many "novelfull" style sites keep it. */
async function ajaxLinks(html, pageUrl) {
  const { origin } = new URL(pageUrl);
  const addresses = new Set();
  const id = /data-novel-id=["']([\w-]+)["']/i.exec(html)?.[1];
  if (id) {
    addresses.add(`${origin}/ajax/chapter-archive?novelId=${id}`);
    addresses.add(`${origin}/ajax-chapter-option?novelId=${id}`);
  }
  for (const [, address] of html.matchAll(/["'](\/(?:[\w/.-]*\/)?(?:ajax|api)\/[\w/.-]*chapters?[\w/.-]*(?:\?[\w=&%.-]*)?)["']/gi)) {
    if (addresses.size < 4 && !/\$|report|comment|=$/i.test(address)) addresses.add(origin + address);
  }
  for (const address of addresses) {
    try {
      const list = (await smartGetText(address, 12000, 20000)).replace(/<\/?template\b[^>]*>/gi, "");
      const found = collectTocLinks(parseHtml(list), pageUrl, ["a[href], option[value]"]);
      if (found.length >= 3 && found.some(chapterish)) return found;
    } catch {
      /* not this address */
    }
  }
  return [];
}

/**
 * Fills the gap of a book page that links only its first and latest chapters,
 * when addresses differ by nothing but the chapter number. A few of the
 * missing pages are opened first: they must exist and hold text.
 */
async function fillNumbers(items, expected) {
  // Some sites put one 0 before every number, long ones too: that is no padding.
  const zero = items.every((i) => /[^\d]0\d+(?:\/|\.html?)?$/.test(i.url)) ? "0" : "";
  const address = new RegExp(`^(.*[^\\d]${zero})(\\d+)(\\/?|\\.html?)$`);
  const parts = items.map((i) => ({ i, m: address.exec(i.url) })).filter(({ m }) => m);
  const groups = new Map();
  for (const part of parts) {
    const key = `${part.m[1]}#${part.m[3]}`;
    groups.set(key, [...(groups.get(key) || []), part]);
  }
  const group = [...groups.values()].sort((a, b) => b.length - a.length)[0];
  if (!group || group.length < 3 || group.length < items.length * 0.6) return null;
  // The number must be the chapter's own, or nearly so, not a database id.
  if (group.some(({ m }) => m[2].length > 1 && m[2][0] === "0")) return null;
  if (group.filter(({ i, m }) => Math.abs((namedNumber(i) ?? -99) - Number(m[2])) <= 5).length < group.length * 0.8) return null;
  const known = new Map(group.map(({ i, m }) => [Number(m[2]), i]));
  const top = Math.max(...known.keys());
  if (Math.min(...known.keys()) > 1 || top > 20_000 || top < expected * 0.9) return null;
  const [, before, , after] = group[0].m;
  const at = (n) => `${before}${n}${after}`;
  const missing = Array.from({ length: top }, (_, k) => k + 1).filter((n) => !known.has(n));
  const probes = new Set([0, 0.33, 0.66, 1].map((f) => missing[Math.floor(f * (missing.length - 1))]));
  const real = await mapPool([...probes], 4, async (n) => {
    try {
      const text = textOf(parseHtml(await smartGetText(at(n), 12000, 25000)).body);
      return text.length > 800 && new RegExp(`(?<!\\d)${n}(?!\\d)`).test(text);
    } catch {
      return false;
    }
  });
  if (!real.every(Boolean)) return null;
  const others = items.filter((i) => !group.some((g) => g.i === i));
  return [...Array.from({ length: top }, (_, k) => known.get(k + 1) || { url: at(k + 1), title: `Chapter ${k + 1}` }), ...others];
}

/** Collects from further pages the links that look like the ones found on the
 *  first, for lists that no selector describes. */
function likeThese(items) {
  const shapes = new Set(items.map((i) => linkShape(i.url)));
  const dirOf = (url) => new URL(url).pathname.replace(/[^/]*\/?$/, "");
  const dir = dirOf(items[0].url);
  // Chapters named freely have no common shape, only a common folder.
  const byFolder = shapes.size > items.length / 2 && dir !== "/" && items.every((i) => dirOf(i.url) === dir);
  return (doc, pageUrl) => {
    const all = collectTocLinks(doc, pageUrl, ["a[href]"]);
    const alike = all.filter((i) => shapes.has(linkShape(i.url)) || (byFolder && dirOf(i.url) === dir && i.title && !tocPageLike(i.url)));
    return withNeighbours(all, alike);
  };
}
/** Adds every further list page to `items`, in page order. */
async function addPages(items, doc, pageUrl, collect) {
  const seen = new Set(items.map((i) => i.url));
  const add = (html) => {
    const pageDoc = parseHtml(html);
    const before = items.length;
    for (const item of collect(pageDoc, pageUrl)) {
      if (!seen.has(item.url)) { seen.add(item.url); items.push(item); }
    }
    return { pageDoc, added: items.length - before };
  };
  // A page the site says does not exist is empty; any other failure is not.
  const load = async ({ url }) => {
    try {
      const html = await smartGetText(url, 12000, 30000);
      if (looksLikeChallenge(html)) throw new Error("blocked page");
      return html || " ";
    } catch (e) {
      if (e?.status === 404 || e?.status === 410) return " ";
      throw e;
    }
  };
  const asked = new Set([normUrl(pageUrl)]);
  const fresh = (pages) => pages.filter((p) => !asked.has(normUrl(p.url)) && asked.add(normUrl(p.url)));
  let guesses = [];
  for (let from = doc; from;) {
    const pages = fresh(tocPages(from, pageUrl));
    const linked = pages.filter((p) => p.linked);
    guesses.push(...pages.filter((p) => !p.linked));
    if (asked.size > MAX_PAGES + guesses.length) throw incompleteError(`chapter list: it has more than ${MAX_PAGES} pages`);
    const htmls = await fetchPagesComplete(linked, 8, load);
    from = null;
    // Pagers often show only the next few pages: look again on the last one.
    htmls.forEach((html) => { from = add(html).pageDoc; });
  }
  // Guessed pages may not exist, so they stop at the first batch without news.
  while (guesses.length) {
    const batch = guesses.splice(0, 8);
    const htmls = await mapPool(batch, 8, (p) => load(p).catch(() => " "));
    if (!htmls.map((html) => add(html).added).some(Boolean)) break;
  }
}

/**
 * Lets the AI take links of other books and menus out of a list. Its answers
 * tend to forget interludes, epilogues and the like, and differ from one call
 * to the next, so it may not take out a link whose address names this book, or
 * one that belongs among the chapters (see withNeighbours).
 */
async function withoutStrays(items, pageUrl) {
  const slug = bookSlug(pageUrl);
  const { pathname } = new URL(pageUrl);
  const ours = (i) => Boolean(slug) && i.url.includes(slug) && new URL(i.url).pathname !== pathname;
  const mixed = items.some((i) => !chapterish(i)) || (items.some(ours) && !items.every(ours));
  if (!aiEnabled() || items.length < 2 || items.length > 400 || !mixed) return items;
  try {
    // Links that the first chapter's page has too are mostly site menus: the
    // AI need not see them.
    let ask = items;
    try {
      const html = await smartGetText(items[0].url, 8000, 12000);
      const shared = new Set(collectTocLinks(parseHtml(html), items[0].url, ["a[href]"]).map((l) => normUrl(l.url)));
      const rest = items.filter((i) => !shared.has(normUrl(i.url)));
      if (rest.length >= 2) ask = rest;
    } catch {
      /* ask about the whole list */
    }
    const chosen = await within(aiFilterChapterLinks(ask, pageUrl), 20_000, null);
    if (!chosen?.length || chosen.length < Math.ceil(ask.length / 2)) return items;
    const keep = new Set(withNeighbours(items, chosen).map((i) => i.url));
    // A page of this book the AI doubts stays: one page too many beats a lost chapter.
    const out = items.filter((i) => keep.has(i.url) || (ours(i) && !tocPageLike(i.url)));
    recordTocAiFilter();
    if (out.length !== items.length) console.warn(`[fetcher] AI chapter filter: ${items.length} -> ${out.length} links for ${pageUrl}`);
    return out;
  } catch (e) {
    console.warn("[fetcher] AI chapter filter failed", e?.message || e);
    return items;
  }
}

export async function tocFromConfig(url, config, linkSelector, out = null, ctx = null) {
  const selectors = [...(linkSelector ? [linkSelector] : []), ...(config?.toc || []), ...COMMON_SELECTORS];
  const bySelectors = (list) => (doc, pageUrl) => collectTocLinks(doc, pageUrl, list);
  const configured = Boolean(linkSelector || config?.toc?.length);
  let best = { items: [], score: 0 };
  const slug = bookSlug(url);
  const names = (items) => Boolean(slug) && items.some((i) => i.url.includes(slug));
  let listPages = [];
  const consider = (items, found) => {
    if (!items?.length) return;
    const score = tocSetScore(items);
    // The book's own list page beats a landing page full of other books.
    const ownList = listPages.includes(found.pageUrl) && names(items) && !names(best.items);
    if (score > best.score || ownList) best = { items, score, ...found };
  };
  // The landing page usually decides. A weak list, or one that seems to be only
  // the latest chapters, sends us on to the book's list page; many sites have
  // one. An unknown site must resolve in tens of seconds, hence the deadline.
  const enough = () => best.score >= STRONG
    && (names(best.items) || !listPages.some((u) => candidates.includes(u) && !tried.has(u)))
    && (configured || !looksPartial(best.items) || tocPages(best.doc, best.pageUrl).length > 0);
  const deadline = Date.now() + 45_000;
  const timeLeft = () => deadline - Date.now();
  const clean = url.split(/[?#]/)[0].replace(/\/$/, "");
  const candidates = [url];
  if (!/\/(chapters?|toc|chapter-list)$/i.test(clean)) {
    candidates.push(`${clean}/chapters`, `${clean}/chapter-list`, `${clean}/toc`);
  }

  const tried = new Set();
  for (let i = 0; i < candidates.length; i++) {
    const pageUrl = candidates[i];
    tried.add(pageUrl);
    if (i > 0 && timeLeft() <= 8_000) break;
    let html;
    let doc;
    try {
      // The landing page gets the full fetch treatment; the others are
      // guesses, so they run on a short leash.
      html = i === 0 ? await getText(pageUrl) : await smartGetText(pageUrl, 7000, 12000);
      doc = parseHtml(html);
    } catch {
      continue;
    }

    if (i === 0) {
      listPages = listPageLinks(doc, pageUrl);
      candidates.splice(1, 0, ...listPages.filter((u) => !candidates.includes(u)));
    }

    consider(collectTocLinks(doc, pageUrl, selectors),
      { doc, pageUrl, layer: configured ? "config" : "generic", collect: bySelectors(selectors) });
    // Where the page fetches its list itself, what it shows is only a taste.
    if (!configured) consider(await ajaxLinks(html, pageUrl), { doc, pageUrl, layer: "ajax", collect: null });
    if (enough()) break;

    const similar = heuristicTocLinks(doc, pageUrl);
    if (similar.length) consider(similar, { doc, pageUrl, layer: "heuristic", collect: likeThese(similar) });
    if (enough()) break;

    // Chapters kept in rows a script turns into links (data-url, onclick…).
    if (!configured) {
      const hidden = hiddenTocLinks(doc, pageUrl);
      if (hidden.length >= 5 && hidden.filter(chapterish).length >= hidden.length * 0.6) {
        consider(sortChapterLinks(hidden), { doc, pageUrl, layer: "hidden", collect: null });
        if (enough()) break;
      }
    }

    if (!configured) {
      const inScripts = scriptLinks(html, pageUrl, best.pageUrl === pageUrl ? best.items : []);
      if (inScripts.length >= Math.max(5, best.items.length + 3)) {
        consider(sortChapterLinks(inScripts), { doc, pageUrl, layer: "script", collect: null });
        if (enough()) break;
      }
    }

    if (best.score >= STRONG) continue; // only looking for a fuller list now

    try {
      const ai = await within(aiTocSelectors(html, pageUrl), 20_000, null);
      if (ai?.toc?.length) {
        const list = [...ai.toc, ...selectors];
        consider(collectTocLinks(doc, pageUrl, ai.toc), { doc, pageUrl, layer: "ai", collect: bySelectors(list) });
      }
    } catch (e) {
      console.warn("[fetcher] AI TOC fallback failed", e?.message || e);
    }
    if (enough()) break;

    // The Madara theme loads its list separately; tocMadara reads all of it.
    if (/wp-manga|madara|manga_id/i.test(html) && timeLeft() > 10_000) {
      try {
        consider(await within(tocMadara(pageUrl), 25_000, []), { doc, pageUrl, layer: "madara", collect: null });
      } catch (e) {
        if (isIncomplete(e)) throw e;
        /* not actually Madara */
      }
      if (enough()) break;
    }
  }
  if (!best.items.length) return [];

  // Not under the deadline above: once a list has won, all of it is the answer.
  const found = best.items.length;
  // Reader auto-adapt: a paginated list's first page is a true prefix —
  // emit it now so the reader opens while the rest crawls. The final
  // returned list stays authoritative; if a later page fails, addPages
  // throws incomplete and this preview must be discarded by converters.
  if (best.collect) {
    try { ctx?.emit?.(sortChapterLinks([...best.items]), { pagesDone: 1 }); } catch { /* preview only */ }
    await addPages(best.items, best.doc, best.pageUrl, best.collect);
  }
  const expected = configured || best.items.length > found ? 0 : expectedCount(best.items);
  if (expected) {
    const filled = await fillNumbers(best.items, expected);
    if (!filled) throw incompleteError(`chapter list: only ${best.items.length} of about ${expected} chapters could be found`);
    if (out) out.layer = "numbered";
    return filled;
  }
  const items = await withoutStrays(best.items, best.pageUrl);
  if (out) out.layer = best.layer;
  return sortChapterLinks(items);
}
