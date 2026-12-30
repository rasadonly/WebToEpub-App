// Generic extraction: config table, heuristic TOC, density/differential content.
// Moved verbatim from fetcher.js (Step 7, pure move; only JSON paths adjusted).
// tocFromConfig orchestration stays in fetcher.js (calls custom tocMadara).
import fs from "node:fs";
import { getText, smartGetText } from "./http.js";
import { parseHtml, absoluteUrl, stripInside, sanitizeHtml, extractWithSelector } from "./html.js";
import { aiContentSelectors } from "../aiParser.js";

/** Last-resort heuristic: the block element with the most paragraph text. */
// ---------------------------------------------------------------------------
// Differential chapter-selector detection. Page furniture (nav, header,
// footer, ads, sidebars) is IDENTICAL on every chapter page of a site;
// only the chapter content and the chapter title actually differ between
// two chapters. So: fetch two chapters, walk down from <body> always
// descending into the child that accounts for nearly all of the parent's
// differing text, and stop at the container where no single child
// dominates. That container IS the chapter content element, and the
// differing h1 is the title. No AI, no guessing from class names - the
// pages themselves vote. Results are cached per host (successes only).
// ---------------------------------------------------------------------------
const detectedSelectorCache = new Map(); // host -> { content, title }

function diffTextOf(el) {
  return (el?.textContent || "").replace(/\s+/g, " ").trim();
}

/** Words present in A but not in B - the "differing text" of a node. */
function diffWordCount(textA, textB) {
  const a = textA ? textA.split(" ") : [];
  if (!a.length) return 0;
  const setB = new Set(textB ? textB.split(" ") : []);
  let n = 0;
  for (const w of new Set(a)) if (!setB.has(w)) n++;
  return n;
}

function counterpartIn(childA, parentB) {
  if (!parentB) return null;
  const tag = childA.tagName?.toLowerCase() || "";
  if (!tag) return null;
  const sibs = [...parentB.children].filter((c) => c.tagName?.toLowerCase() === tag);
  if (!sibs.length) return null;
  const sibsA = [...childA.parentElement.children].filter((c) => c.tagName?.toLowerCase() === tag);
  const idx = sibsA.indexOf(childA);
  return sibs[Math.min(idx, sibs.length - 1)] || null;
}

function selectorForElement(el, doc) {
  const tag = el.tagName?.toLowerCase() || "div";
  const id = el.getAttribute?.("id") || "";
  if (id && /^[A-Za-z_][\w-]*$/.test(id)) {
    const sel = `#${id}`;
    try {
      if (doc.querySelector(sel)?.textContent === el.textContent) return sel;
    } catch {
      /* fall through */
    }
  }
  const classes = (el.getAttribute?.("class") || "").split(/\s+/).filter((c) => /^[A-Za-z_][\w-]*$/.test(c));
  for (const cls of classes) {
    const sel = `${tag}.${cls}`;
    try {
      if (doc.querySelector(sel)?.textContent === el.textContent) return sel;
    } catch {
      /* next class */
    }
  }
  const parts = [];
  let cur = el;
  while (cur && cur.tagName && cur.tagName.toLowerCase() !== "body") {
    const t = cur.tagName.toLowerCase();
    const parent = cur.parentElement;
    if (!parent) break;
    const sibs = [...parent.children].filter((c) => c.tagName === cur.tagName);
    parts.unshift(sibs.length > 1 ? `${t}:nth-of-type(${sibs.indexOf(cur) + 1})` : t);
    cur = parent;
  }
  return ["body", ...parts].join(" > ");
}

export async function detectChapterSelectors(urlA, urlB) {
  let host = "";
  try {
    host = new URL(urlA).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
  if (host && detectedSelectorCache.has(host)) return detectedSelectorCache.get(host);
  let result = null;
  try {
    const [htmlA, htmlB] = await Promise.all([
      smartGetText(urlA, 15000, 45000),
      smartGetText(urlB, 15000, 45000),
    ]);
    const docA = parseHtml(htmlA);
    const docB = parseHtml(htmlB);
    for (const doc of [docA, docB]) {
      doc.querySelectorAll("script, style, noscript, svg, template").forEach((n) => n.remove());
    }
    // Title: a differing h1 (then h2/h3) with short text.
    let title = "";
    for (const tag of ["h1", "h2", "h3"]) {
      const tA = docA.querySelector(tag);
      const tB = docB.querySelector(tag);
      const txtA = diffTextOf(tA);
      const txtB = diffTextOf(tB);
      if (tA && txtA && txtA !== txtB && txtA.length <= 200) {
        title = selectorForElement(tA, docA);
        break;
      }
    }
    // Content: descend from <body> into the child holding nearly all of
    // the parent's differing text; stop where no child dominates.
    let nodeA = docA.body;
    let nodeB = docB.body;
    for (let depth = 0; depth < 12 && nodeA && nodeB; depth++) {
      const kidsA = [...nodeA.children].filter((c) => c.tagName);
      if (!kidsA.length) break;
      const scored = kidsA
        .map((childA) => {
          const childB = counterpartIn(childA, nodeB);
          if (!childB) return null;
          return { childA, childB, diff: diffWordCount(diffTextOf(childA), diffTextOf(childB)), len: diffTextOf(childA).length };
        })
        .filter(Boolean);
      const total = scored.reduce((s, c) => s + c.diff, 0);
      if (!total) break;
      scored.sort((a, b) => b.diff - a.diff);
      const top = scored[0];
      // Share is measured against the PARENT's own differing text, not
      // the sum of the children's: word-set differences do not add up
      // linearly (a chrome word can differ in two children yet count once
      // in the parent), and the sum understated the dominant child on
      // table-layout pages, stalling the descent at <body>.
      const parentDiff = diffWordCount(diffTextOf(nodeA), diffTextOf(nodeB));
      if (top.diff < 0.7 * parentDiff || top.len < 300) break;
      nodeA = top.childA;
      nodeB = top.childB;
    }
    const content = nodeA && nodeA !== docA.body ? selectorForElement(nodeA, docA) : "";
    if (content) result = { content, title };
  } catch {
    result = null;
  }
  if (result && host) detectedSelectorCache.set(host, result);
  return result;
}

export function bodyByDensity(doc) {
  let best = null;
  let bestScore = 0;
  const scored = [];
  // Removed before scoring: a wrapper around the chapter and a long comment
  // section would otherwise outscore the chapter itself.
  doc.querySelectorAll(NOT_CHAPTER).forEach((el) => { if (el !== doc.body) el.remove(); });
  const nodes = doc.querySelectorAll("div, article, section, main, td");
  nodes.forEach((el) => {
    const paras = el.querySelectorAll("p, br").length;
    const text = (el.textContent || "").trim();
    if (text.length < 400) return;
    const links = el.querySelectorAll("a").length;
    const linkText = [...el.querySelectorAll("a")].reduce(
      (n, a) => n + (a.textContent || "").length,
      0
    );
    // Penalise link-heavy blocks (nav / chapter lists), reward paragraphs.
    const score = text.length * (1 - Math.min(linkText / text.length, 0.9)) + paras * 40 - links * 20;
    scored.push({ el, score, textLen: text.length });
    if (score > bestScore) bestScore = score;
  });
  // Deepest/smallest node within 90% of best score: wrappers score high
  // by containing the chapter plus nav/comments; the chapter block
  // itself is nearly as dense but far smaller.
  const near = scored.filter((x) => x.score >= bestScore * 0.9);
  near.sort((a, b) => a.textLen - b.textLen);
  best = near[0]?.el || null;
  if (!best) return "";
  // A chapter cut in pieces (by an ad, say) continues in the block's twins or
  // in loose paragraphs beside it: then the parent is the chapter.
  const parent = best.parentElement;
  if (near.some((x) => x.el === parent) && [...parent.children].some((el) => el !== best
    && (el.tagName === "P" || (el.tagName === best.tagName && el.className === best.className))
    && (el.textContent || "").trim().length >= 80)) best = parent;
  stripInside(best, "script, style, iframe, ins, nav, header, footer, form, .ads, .adsbygoogle, a[href*='utm_'], a[href^='mailto:']");
  return sanitizeHtml(best.innerHTML);
}

// Page furniture that can hold more text than a short chapter.
const NOT_CHAPTER = "nav, aside, footer, #comments, .comments, .comments-area, .comment-list, #disqus_thread";

// Containers that only ever hold the chapter itself.
const CHAPTER_CONTAINERS = [
  "#storytext", ".storytext", "#chapter-content", ".chapter-content", "#chr-content",
  "#mw-content-text", "div.entry-content", "div.post-content", "div.reading-content",
];
// Page-level containers: usually the chapter plus menus or comments.
const PAGE_CONTAINERS = ["main", "article", "#content", ".content"];

const htmlTextLength = (html) => String(html || "").replace(/<[^>]+>/g, "").trim().length;

/**
 * Picks the chapter out of a page without AI: the caller's and site-config
 * selectors, known chapter containers, the densest text block, then page-level
 * containers. `solid` is false when only a scrap of text was found.
 */
export function pickChapter(doc, siteSelectors = []) {
  let weak = "";
  const firstSolid = (selectors) => {
    for (const sel of selectors) {
      const html = extractWithSelector(doc, sel);
      const length = htmlTextLength(html);
      if (length >= 200) return html;
      if (!weak && length >= 20) weak = html;
    }
    return "";
  };
  let html = firstSolid(siteSelectors);
  if (html) return { html, layer: "config", solid: true };
  html = firstSolid(CHAPTER_CONTAINERS);
  if (html) return { html, layer: "generic", solid: true };
  const dense = bodyByDensity(doc);
  if (htmlTextLength(dense) >= 200) return { html: dense, layer: "density", solid: true };
  html = firstSolid(PAGE_CONTAINERS);
  if (html) return { html, layer: "generic", solid: true };
  if (weak) return { html: weak, layer: "weak", solid: false };
  return { html: dense, layer: dense ? "density" : "failed", solid: false };
}

/**
 * Chapter body for any site without a hand-written parser: user selector first,
 * then pickChapter's fixed order. AI-detected selectors are tried only when
 * that finds nothing solid and AI_CONTENT_FALLBACK=1 is set.
 */
export async function bodyGeneric(url, selector, out = null) {
  const win = (layer, html) => { if (out) out.layer = layer; return html; };
  let config = null;
  try {
    config = lookupSiteConfig(new URL(url).hostname);
  } catch {
    /* ignore */
  }
  const rawHtml = await smartGetText(url, 20000, 75000);
  const doc = parseHtml(rawHtml);
  const picked = pickChapter(doc, [...(selector ? [selector] : []), ...(config?.content || [])]);
  if (picked.solid || process.env.AI_CONTENT_FALLBACK !== "1") return win(picked.layer, picked.html);

  // Raced so a hanging provider cannot stall the chapter pipeline.
  try {
    const ai = await Promise.race([
      aiContentSelectors(rawHtml, url),
      new Promise((r) => setTimeout(() => r(null), 20000)),
    ]);
    const html = ai?.content ? extractWithSelector(doc, ai.content) : "";
    if (htmlTextLength(html) >= 200) {
      if (!ai.remove) return win("ai", html);
      try {
        const root = parseHtml(`<div id="__ai">${html}</div>`).querySelector("#__ai");
        stripInside(root, ai.remove);
        return win("ai", root.innerHTML);
      } catch {
        return win("ai", html);
      }
    }
  } catch (e) {
    console.warn("[fetcher] AI content fallback failed", e?.message || e);
  }
  return win(picked.layer, picked.html);
}

// ---------------- Generic site table ----------------
//
// siteConfigs.json is generated from the ~380 vendored WebToEpub parsers
// (see scripts/generate-superset-configs.mjs + registry). Each entry maps a domain to the TOC
// link selectors and chapter-content selectors that parser uses, which lets the
// Node backend handle hundreds of sites without hand-porting every parser.

const SITE_CONFIGS = JSON.parse(
  fs.readFileSync(new URL("../siteConfigs.json", import.meta.url), "utf8")
);

/** Domain lookup that tolerates www./m. prefixes and sub-domains. */
export function lookupSiteConfig(hostname) {
  let host = String(hostname || "").toLowerCase().replace(/^www\./, "");
  if (SITE_CONFIGS[host]) return SITE_CONFIGS[host];
  if (SITE_CONFIGS[`www.${host}`]) return SITE_CONFIGS[`www.${host}`];
  const parts = host.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join(".");
    if (SITE_CONFIGS[suffix]) return SITE_CONFIGS[suffix];
  }
  return null;
}

// S1 (26 Dec 2026): supported set is separated from siteConfigs keys.
// Adding a config fallback entry must NOT promote a domain to supported
// (19 superset domains are unsupported, incl. premium webnovel.com).
// server/src/sites/supportedDomains.json is GENERATED from registry.json
// supported flags by scripts/sync-registry.mjs — do not edit by hand.
const SUPPORTED_DOMAINS = JSON.parse(
  fs.readFileSync(new URL("../sites/supportedDomains.json", import.meta.url), "utf8")
).domains;

/** Head list formerly inlined in supportedDomains(); kept as custom-host
 *  inventory for registry extraction (flags.head), not the supported set. */
const SUPPORTED_HEAD = [
    "freewebnovel.com",
    "novelfire.net",
    "novgo.me",
    "novelbuddy.com",
    "novelbuddy.me",
    "novelphoenix.com",
    "novelfreely.com",
    "truyenfull.live",
    "skynovels.net",
    "chireads.com",
    "novelfrance.fr",
    "xperimentalhamid.com",
    "webnovelonline.com",
    "crescentmoon.blog",
    "novelarrow.com",
    "novelfull.com",
    "novelfull.net",
    "wattpad.com",
    "snowytranslations.com",
    "honeyfeed.fm",
    "mtlnovel.me",
    "mtl-novel.com",
    "wntl.net",
    "novelnow.com",
];

/** Every domain the backend claims as supported (registry flag, 239). */
export function supportedDomains() {
  return [...SUPPORTED_DOMAINS].sort();
}

// Whole path segments only: /author/x is not a chapter, /author-s-pov/chapter-1 is.
const NON_CHAPTER = /\/(login|register|signup|search|tag|genre|author|category|user|profile|contact|about|privacy|terms|feed|rss|comment-page-\d+)(?=[/?#.]|$)/i;

/** Host without www./m., so a list may link to the other spelling of its site. */
function siteOf(url) {
  try {
    return new URL(url).hostname.replace(/^(www|m)\./, "");
  } catch {
    return "";
  }
}

const READ_BUTTON = /^(?:(?:start|begin|continue)(?: reading)?|read(?: (?:now|online|first|latest|last|from start|from the beginning))?(?: chapter)?)$/i;

/** A link's text without the release date that many themes put inside it. */
function linkTitle(a) {
  const full = textOf(a);
  const dates = [...(a.querySelectorAll?.("time, [class*='date']") || [])].map(textOf)
    .filter((t) => t.length < 30 && /\d/.test(t) && !/chap|^ch\b|第/i.test(t));
  const bare = dates.reduce((text, date) => (text.endsWith(date) ? text.slice(0, -date.length).trim() : text), full);
  return bare || full;
}

/** Links that only turn or sort the list they stand in. */
function ownListLink(url, pageUrl) {
  if (!url.includes("?")) return false;
  try {
    const u = new URL(url);
    return u.pathname === new URL(pageUrl).pathname
      && [...u.searchParams.keys()].every((k) => k === pageParamOf(u) || /^(?:order|sort|dir|direction|tab)$/i.test(k));
  } catch {
    return false;
  }
}

const HIDDEN_URL_ATTRS = ["data-url", "data-href", "data-link", "data-chapter-url", "data-target"];
const RELEASE_ATTRS = ["data-release", "data-release-date", "data-date", "data-time", "data-datetime", "data-publish", "data-published-at"];
const ONCLICK_URL = /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:assign|replace)\(\s*["']([^"']+)["']\s*\)/;

/** A url a script would navigate to, from an onclick or javascript: href. */
function scriptNavUrl(code) {
  const m = ONCLICK_URL.exec(code || "");
  return m?.[1] || m?.[2] || "";
}

/** Rows a script turns into links: data-url/data-href/… attributes, or an
 *  onclick that navigates. Rows still scheduled, or marked locked/premium,
 *  are not chapters yet and stay out. `scope` limits the search to one part
 *  of the page (a blog contents page's own text). */
export function hiddenTocLinks(doc, pageUrl, scope = "") {
  const site = siteOf(pageUrl);
  const out = [];
  const seen = new Set();
  const at = scope ? `${scope} ` : "";
  let nodes;
  try {
    nodes = doc.querySelectorAll(`${at}[data-url], ${at}[data-href], ${at}[data-link], ${at}[data-chapter-url], ${at}[onclick]`);
  } catch {
    return [];
  }
  nodes.forEach((el) => {
    const cls = String(el.getAttribute?.("class") || "");
    if (/(^|[\s_-])(_password|_future|locked|premium)([\s_-]|$)/i.test(cls)) return;
    if (/^(?:true|1|yes)$/i.test(el.getAttribute?.("data-locked") || "")) return;
    for (const attr of RELEASE_ATTRS) {
      const when = Date.parse(el.getAttribute?.(attr) || "");
      if (Number.isFinite(when) && when > Date.now()) return;
    }
    let href = "";
    for (const attr of HIDDEN_URL_ATTRS) {
      const v = el.getAttribute?.(attr) || "";
      if (v && (/^(?:https?:)?\/\//i.test(v) || v.startsWith("/") || v.startsWith("./") || v.startsWith("../"))) { href = v; break; }
    }
    if (!href) href = scriptNavUrl(el.getAttribute?.("onclick"));
    if (!href || href.startsWith("#")) return;
    const abs = absoluteUrl(pageUrl, href);
    if (!/^https?:/.test(abs) || (site && siteOf(abs) !== site)) return;
    if (NON_CHAPTER.test(abs) || ownListLink(abs, pageUrl) || seen.has(abs)) return;
    seen.add(abs);
    out.push({ url: abs, title: el.getAttribute?.("data-title") || el.getAttribute?.("data-name") || linkTitle(el) || el.getAttribute?.("title") || "" });
  });
  return out;
}

/** Turns anchors matched by a config's TOC selectors into chapter entries. */
export function collectTocLinks(doc, pageUrl, selectors) {
  const out = [];
  const seen = new Map(); // address -> its entry
  const site = siteOf(pageUrl);
  for (const sel of selectors) {
    let nodes;
    // Only append " a" when the selector doesn't already target links/options.
    const targetsLinks = /(^|[\s>+~])(a|option)\b|\ba\[|\boption\[/.test(sel);
    try {
      nodes = doc.querySelectorAll(targetsLinks ? sel : `${sel} a`);
    } catch {
      continue;
    }

    nodes.forEach((a) => {
      let href = a.getAttribute?.("href") || a.getAttribute?.("value");
      if (href?.startsWith("javascript:")) href = scriptNavUrl(href);
      if (!href || href.startsWith("#")) return;
      const abs = absoluteUrl(pageUrl, href);
      if (site && siteOf(abs) !== site) return;
      if (NON_CHAPTER.test(abs) || ownListLink(abs, pageUrl)) return;
      const title = linkTitle(a) || a.getAttribute?.("title") || "";
      const known = seen.get(abs);
      if (known) {
        // A "Start reading" button above the list is not the chapter's name.
        if (READ_BUTTON.test(known.title) && title) known.title = title;
        // Nor is a picture that links there first: the named link has the place.
        if (known.title || !title) return;
        out.splice(out.indexOf(known), 1);
      }
      const item = { url: abs, title };
      seen.set(abs, item);
      out.push(item);
    });
    if (out.length) break; // first selector that matches wins
  }
  return out;
}

const PAGINATION_SELECTORS = [
  ".pagination a[href]",
  ".paging a[href]",
  "ul.pager a[href]",
  ".page-nav a[href]",
  ".page-numbers a[href]",
  "a.page-numbers[href]",
  ".pages a[href]",
  ".pager a[href]",
  "nav.pagination a[href]",
  "[class*='pagination'] a[href]",
  "[class*='page-num'] a[href]",
  "select.listpage option[value]",
  "select#pagination option[value]",
].join(", ");

/** The query parameter that holds a list page's number: page, p, chapters_page… */
function pageParamOf(u) {
  return [...u.searchParams.keys()].find((k) => /^(?:p|pg|page|pageno|page_?num(?:ber)?|(?:toc|list|chapters?)[-_]?page)$/i.test(k)
    && /^\d+$/.test(u.searchParams.get(k)));
}

/** A link from the page to another page of its own list, whatever its pager
 *  looks like: the same address with a page number added. */
function ownPageLink(url, pageUrl) {
  const u = new URL(url);
  const own = new URL(pageUrl).pathname.replace(/\/$/, "");
  const path = u.pathname.replace(/\/$/, "");
  if (path === own) return Boolean(pageParamOf(u));
  if (!path.startsWith(`${own}/`)) return false;
  const rest = path.slice(own.length);
  // /catalog/123/2 is a page of a list; /book/123/2 is more likely chapter 2.
  return /^\/page[/-]\d+$/i.test(rest) || (/^\/\d+$/.test(rest) && LIST_PATH.test(own));
}
const LIST_PATH = /\/(?:catalog(?:ue)?|chapters?|chapter-?list|toc|contents|mulu)(?:\/|$)/i;

/** Extracts the page number encoded in a URL, or 0. */
function pageNumberOf(absUrl) {
  let u;
  try {
    u = new URL(absUrl);
  } catch {
    return 0;
  }
  const key = pageParamOf(u);
  if (key) return Number(u.searchParams.get(key));
  const m =
    /\/page[/-](\d+)/i.exec(u.pathname) ||
    /[?&](?:page|p|pg)=(\d+)/i.exec(u.search) ||
    /[-_/]trang[-_/](\d+)/i.exec(u.pathname) ||
    /[-_](\d+)\.html?$/i.exec(u.pathname);
  return m ? Number(m[1]) : 0;
}

/** Builds the URL of page `n` from a template URL that already has a page marker. */
function pageUrlTemplate(sampleUrl, n) {
  const u = new URL(sampleUrl);
  u.hash = "";
  const key = pageParamOf(u);
  if (key) {
    u.searchParams.set(key, String(n));
    return u.href;
  }
  if (/\/page[/-]\d+/i.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/page([/-])\d+/i, `/page$1${n}`);
    return u.href;
  }
  if (/[-_/]trang[-_/]\d+/i.test(u.pathname)) {
    u.pathname = u.pathname.replace(/([-_/]trang[-_/])\d+/i, `$1${n}`);
    return u.href;
  }
  if (LIST_PATH.test(u.pathname) && /\/\d+\/\d+\/?$/.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\d+(\/?)$/, `${n}$1`);
    return u.href;
  }
  u.searchParams.set("page", String(n));
  return u.href;
}

/**
 * Finds every extra TOC page. Handles query pagination (?page=2), path
 * pagination (/page/2, /trang-2), `<option>` page pickers, and "last page"
 * links that only expose the highest page number.
 * Returns [{ url, n, linked }]: `linked` pages lie within the range this
 * book's own page links reach; the others are guessed from link text or lead
 * to another part of the site.
 */
export function tocPages(doc, pageUrl) {
  const explicit = [];
  let linkedMax = 1;
  let textMax = 1;
  let template = null;
  const slug = bookSlug(pageUrl);
  const { pathname } = new URL(pageUrl);
  const site = siteOf(pageUrl);
  let firstPage = 2;

  const pagers = new Set(doc.querySelectorAll(PAGINATION_SELECTORS));
  for (const a of new Set([...pagers, ...doc.querySelectorAll("a[href], option[value]")])) {
    const href = a.getAttribute("href") || a.getAttribute("value");
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) continue;
    const url = absoluteUrl(pageUrl, href);
    if (!/^https?:/.test(url) || siteOf(url) !== site) continue;
    const own = ownPageLink(url, pageUrl);
    // Pagers have countless class names: a link that is plainly another page
    // of this very list counts wherever it stands.
    if (!pagers.has(a) && !own) continue;
    const n = pageNumberOf(url) || (own ? Number(/(\d+)\/?$/.exec(new URL(url).pathname)?.[1] || 0) : 0);
    const text = (a.textContent || "").trim();
    if (n === 1 && text === "2") firstPage = 1; // pages counted from 0
    if (n >= firstPage) {
      const linked = own || new URL(url).pathname === pathname || Boolean(slug && url.includes(slug));
      explicit.push({ url, n, linked });
      if (linked) {
        linkedMax = Math.max(linkedMax, n);
        template ??= url;
      }
    }
    // Some sites put the page count only in the link text ("Last (37)").
    const textN = Number(text.replace(/[^\d]/g, ""));
    if (textN > textMax && textN < 5000) textMax = textN;
  }

  template ??= explicit[0]?.url || pageUrl;
  const pages = new Map();
  for (let n = firstPage; n <= Math.max(linkedMax, textMax, ...explicit.map((e) => e.n)); n++) {
    const url = pageUrlTemplate(template, n);
    pages.set(url, { url, n, linked: n <= linkedMax });
  }
  // Keep any explicitly-linked page that the template didn't reproduce.
  for (const e of explicit) if (!pages.has(e.url)) pages.set(e.url, e);
  pages.delete(pageUrl);
  return [...pages.values()];
}

/** The longest path segment: the part of a book's address that names it. */
export function bookSlug(pageUrl) {
  try {
    return new URL(pageUrl).pathname.split("/").filter(Boolean)
      .reduce((a, b) => (b.length > a.length ? b : a), "").replace(/\.[a-z]{2,5}$/i, "");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Generic-path helpers: quality scoring + a deterministic chapter-list
// heuristic. These run with no AI at all, so an unknown site still converts
// when the AI providers are down.
// ---------------------------------------------------------------------------
export const CHAPTERISH_RE = /(chapter|chap|episode|ep|part|ch)[-_/ ]?\d+|\/c\d+[-_/]|\d+\.html?$/i;

// Site-utility links (log in, create account, edit, history, permanent
// link, mobile view...) form same-shaped clusters on article-style pages
// and must never be mistaken for a chapter list.
const UTILITY_URL_RE = /(title=Special:|title=User:|title=Help:|title=Wikipedia:|[\?&]action=(edit|history|info|protect|delete|move|watch|unwatch)|[\?&](oldid|returnto|mobileaction|printable|redlink|veaction)=|\/(log[-_]?in|log[-_]?out|register|sign[-_]?up|create[-_]?account|user\/login|account\/login)\b)/i;

export function tocSetScore(items) {
  if (!items?.length) return 0;
  let chap = 0;
  let util = 0;
  for (const i of items) {
    if (CHAPTERISH_RE.test(i.url) || CHAPTERISH_RE.test(i.title || "")) chap++;
    if (UTILITY_URL_RE.test(i.url)) util++;
  }
  return items.length * 2 + chap - util * 3;
}

/** A link's path with its numbers and chapter name blanked out: all chapters
 *  of a book share one shape (/book/chapter-12-a-name -> /book/chapter-#). */
export function linkShape(url) {
  return new URL(url).pathname
    .replace(/\/$/, "")
    .replace(/\d+/g, "#")
    .replace(/((?:^|[^a-z])(?:chapter|chap|episode|ep|part|ch)[-_/ ]?#)[^/]*$/i, "$1")
    .replace(/\/#[-_][^/]*$/, "/#");
}

/** The folder a chapter's page sits in, numbers (dates, ids) blanked out. */
const folderOf = (url) => linkShape(url).replace(/[^/]*$/, "");
const SPECIAL_CHAPTER = /prolog|epilog|interlude|intermission|side.?stor|extra|bonus|special|afterword|foreword|preface|appendix|finale|the end|volume|^\s*\d+\s*[.:)\-–]/i;
export const tocPageLike = (url) => /[?&](?:page|p|pg|pageNo)=\d+|\/page[/-]\d+/i.test(url);

/**
 * Chapters often have neighbours that do not look like chapters: interludes,
 * epilogues, posts with a name only. Returns the links of `all` that are in
 * `chosen`, or that sit in the same folder and stand among the chosen ones or
 * have a name such chapters have.
 */
export function withNeighbours(all, chosen) {
  const keep = new Set(chosen.map((i) => i.url));
  const count = new Map();
  for (const url of keep) count.set(folderOf(url), (count.get(folderOf(url)) || 0) + 1);
  const folder = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  const first = all.findIndex((i) => keep.has(i.url));
  const last = all.findLastIndex((i) => keep.has(i.url));
  return all.filter((i, at) => keep.has(i.url) || (folderOf(i.url) === folder && !tocPageLike(i.url)
    && ((at > first && at < last) || (folder !== "/" && SPECIAL_CHAPTER.test(i.title || "")))));
}

const lastNumber = (text, re) => {
  const all = [...String(text || "").matchAll(re)];
  return all.length ? parseFloat(all.at(-1)[1]) : null;
};
// Not the digits a random id ("chapter/65f8efdb603") starts with.
const CHAPTER_NUMBER = /(?:^|[^a-z])(?:chapter|chap|episode|ch)[-_/ ]?(\d+(?:\.\d+)?)(?![0-9a-f]{6})/gi;
const PART_NUMBER = /(?:^|[^a-z])(?:ep|part)[-_/ ]?(\d+(?:\.\d+)?)/gi;

/** The chapter number in a link's address or title, or null. */
export function chapterNumber({ url, title }) {
  return lastNumber(url, CHAPTER_NUMBER)
    ?? lastNumber(title, CHAPTER_NUMBER)
    ?? lastNumber(url, PART_NUMBER)
    ?? lastNumber(title, PART_NUMBER)
    ?? lastNumber(url, /(\d+(?:\.\d+)?)\.html?$/gi)
    ?? lastNumber(new URL(url).pathname, /[-_/](\d+(?:\.\d+)?)\/?$/g);
}

/** Order a link set by the chapter number in its URL/title when most of the
 *  set is numbered (fixes newest-first lists); otherwise keep page order. */
export function sortChapterLinks(items) {
  const decorated = items.map((item, idx) => ({ item, idx, n: chapterNumber(item) }));
  const numbers = decorated.map((d) => d.n).filter((n) => n !== null);
  if (numbers.length < Math.max(3, items.length * 0.6)) return items;
  // Only reorder a newest-first (descending) list; ascending lists keep
  // page order. A "Read first" button can put chapter 1 above such a list.
  const newestFirst = numbers.filter((n, i) => i && n < numbers[i - 1]).length > numbers.length / 2;
  if (numbers[0] <= numbers.at(-1) && !newestFirst && new Set(numbers).size === numbers.length) return items;
  // Numbers that start again in each volume cannot be sorted by: turn a
  // newest-first list around as a whole instead.
  if (new Set(numbers).size < numbers.length * 0.9) {
    const falls = numbers.filter((n, i) => i && n < numbers[i - 1]).length;
    const rises = numbers.filter((n, i) => i && n > numbers[i - 1]).length;
    return falls > rises ? items.toReversed() : items;
  }
  if (numbers[0] <= numbers.at(-1) && !newestFirst) return items;
  decorated.sort((x, y) => (x.n ?? Infinity) - (y.n ?? Infinity) || x.idx - y.idx);
  return decorated.map((d) => d.item);
}

/**
 * Deterministic TOC extraction: group every same-origin anchor by its URL
 * path template (digit runs collapsed). A book's chapter list is almost
 * always the largest template group whose links look like chapters and sit
 * under the book's own path. Returns [] when no group qualifies.
 */
export function heuristicTocLinks(doc, pageUrl) {
  const anchors = collectTocLinks(doc, pageUrl, ["a[href]"]);
  const known = new Set(anchors.map((i) => i.url));
  const all = [...anchors, ...hiddenTocLinks(doc, pageUrl).filter((i) => !known.has(i.url))]
    .filter((i) => !UTILITY_URL_RE.test(i.url));
  if (all.length < 3) return [];
  const slug = bookSlug(pageUrl);
  const groups = new Map();
  for (const item of all) {
    const template = linkShape(item.url);
    if (!groups.has(template)) groups.set(template, []);
    groups.get(template).push(item);
  }
  let best = null;
  let desperate = null;
  for (const items of groups.values()) {
    if (items.length < 3) continue;
    const chap = items.filter((i) => CHAPTERISH_RE.test(i.url) || CHAPTERISH_RE.test(i.title || "")).length;
    const chapShare = chap / items.length;
    const prefixShare = slug
      ? items.filter((i) => i.url.includes(slug)).length / items.length
      : 0;
    const score = tocSetScore(items) * (0.35 + chapShare + prefixShare);
    if (chapShare >= 0.3 && (!desperate || score > desperate.score)) desperate = { items, score };
    // Qualified: mostly chapter-like, or mostly under the book's own path.
    if (chapShare >= 0.5 || prefixShare >= 0.5) {
      if (!best || score > best.score) best = { items, score };
    }
  }
  const winner = best || desperate;
  if (winner) return sortChapterLinks(withNeighbours(all, winner.items));
  // Fallback: unique-slug chapters (story collections, unnumbered posts).
  // When no URL template repeats enough to form a cluster, a set of direct
  // children of the book's own path - same-origin links exactly one segment
  // below the book page, in document order - is the chapter list:
  // navigation lives elsewhere (root, parent, or sibling paths), so it
  // cannot pollute this set. Requires at least 5 such links making up at
  // least half of the page's links, so a page with a few stray same-path
  // links does not get a junk TOC.
  try {
    const bookPath = new URL(pageUrl).pathname.replace(/\/?$/, "/");
    if (bookPath.split("/").filter(Boolean).length >= 1) {
      const kids = all.filter((i) => {
        let p;
        try {
          p = new URL(i.url).pathname;
        } catch {
          return false;
        }
        if (!p.startsWith(bookPath)) return false;
        const rest = p.slice(bookPath.length);
        if (!rest || rest.includes("/")) return false;
        if (/\.(css|js|png|jpe?g|gif|svg|webp|ico|pdf|zip)$/i.test(rest)) return false;
        return (i.title || "").trim().length > 0;
      });
      const seen = new Set();
      const uniq = kids.filter((i) => {
        if (seen.has(i.url)) return false;
        seen.add(i.url);
        return true;
      });
      if (uniq.length >= 5 && uniq.length * 2 >= all.length) return uniq;
    }
  } catch {
    /* ignore */
  }
  return [];
}


// Shared parser helpers (Step 7 pure move).
export const textOf = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

export async function tryText(url) {
  try {
    return await getText(url);
  } catch {
    return "";
  }
}

/** Collect links from an HTML string with a selector, keeping order. */
export function linksFrom(html, base, selector, titleSelector) {
  const out = [];
  if (!html) return out;
  parseHtml(html)
    .querySelectorAll(selector)
    .forEach((a) => {
      const href = a.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
      const title = titleSelector ? textOf(a.querySelector(titleSelector)) || textOf(a) : textOf(a);
      out.push({ url: absoluteUrl(base, href), title });
    });
  return out;
}

export function dedupeByUrl(items) {
  const seen = new Set();
  return items.filter((i) => i.url && !seen.has(i.url) && seen.add(i.url));
}


// Moved from fetcher.js (Step 8c): bodyNovelCool + firecrawlChapter share it.
// Extract chapter HTML from a page fetched through the Firecrawl session
// route, reusing the same selectors the normal parsers use.
export function extractChapterFromHtml(rawHtml, url, key, selector) {
  const doc = parseHtml(rawHtml);
  if (key === "royalroad") {
    return extractWithSelector(doc, ".chapter-inner.chapter-content, .chapter-content");
  }
  if (key === "shanghaifantasy") {
    doc.querySelectorAll(".patreon1, nav, button, template, #comments, footer, .hideme, .ai-viewports, .code-block, script, ins").forEach((e) => e.remove());
    return extractWithSelector(doc, "div.contenta, body > div.flex, article");
  }
  let config = null;
  try { config = lookupSiteConfig(new URL(url).hostname); } catch { /* ignore */ }
  return pickChapter(doc, [...(selector ? [selector] : []), ...(config?.content || [])]).html;
}

