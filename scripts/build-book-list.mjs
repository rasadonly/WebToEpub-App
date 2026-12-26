#!/usr/bin/env node
/**
 * build-book-list.mjs — collects the books of the small translation sites into
 * server/src/search/bookList.json, which the novel search reads.
 *
 *   node scripts/build-book-list.mjs              all sites (a few minutes)
 *   node scripts/build-book-list.mjs a.com b.com  only these
 *
 * Only titles, addresses and chapter counts are kept. A site that does not
 * answer keeps the books it had. Sites are listed in bookListSites.json;
 * `pages` names list pages of sites that publish no list of their own.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chapterNumber } from "../server/src/fetch/generic.js";
import { chaptersInText } from "../server/src/parsers/blogarchive.js";
import { parseHtml, plainText } from "../server/src/fetch/html.js";

const DIR = new URL("../server/src/search/", import.meta.url);
const OUT = new URL("bookList.json", DIR);
const config = JSON.parse(readFileSync(new URL("bookListSites.json", DIR), "utf8"));
const BOOK_TYPES = ["fcn_story", "wp-manga", "webnovel", "series", "novel"];
const LEAST = 4; // chapters that make a category or page a book
const NOT_BOOKS = /uncategor|announce|\bnews\b|update|\bblog|random|review|recommend|\bother|misc|manga|manhwa|manhua|comic|anime|personal|complete|ongoing|dropped|hiatus|^(?:web |light )?novels?$|translat|^chapters?$|teaser|^\d+$|status|admin|project|genre|^(?:romance|fantasy|comedy|drama|action|mystery|horror|historical|modern|josei|shoujo|shounen|seinen|harem|mature|smut|yuri|yaoi|bl|gl|r-?1[58]|adult|slice of life|school life|supernatural|xianxia|wuxia|transmigration|rebirth|adventure|sci-?fi|psychological|tragedy|web|index)$|master ?list|about|contact|privacy|terms|\bfaq\b|home|讨论|recipe/i;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, tries = 3) {
  for (let n = 1; ; n++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36" }, signal: AbortSignal.timeout(45_000) });
      if (r.ok) return { text: await r.text(), url: r.url, pages: Number(r.headers.get("x-wp-totalpages")) || 0 };
      if (r.status === 404 || r.status === 400 || r.status === 401) return null;
      throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      if (n >= tries) throw e;
      await pause(2000 * n);
    }
  }
}
const json = async (url) => { const r = await get(url); try { return r && { data: JSON.parse(r.text), pages: r.pages }; } catch { return null; } };
async function every(url) { // all pages of a WordPress list
  const first = await json(`${url}&page=1`);
  if (!Array.isArray(first?.data)) return [];
  const out = [...first.data];
  for (let page = 2; first.data.length === 100 && page <= (first.pages || 20); page++) {
    const next = await json(`${url}&page=${page}`);
    if (!Array.isArray(next?.data) || !next.data.length) break;
    out.push(...next.data);
  }
  return out;
}

const bare = (host) => host.replace(/^www\./, "");
const pathOf = (url) => new URL(url).pathname.replace(/\/$/, "");
const nameFromPath = (url) => decodeURIComponent(pathOf(url).split("/").pop()).replace(/[-_]+/g, " ").replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
const cleanTitle = (html) => plainText(html).replace(/\s+/g, " ")
  .replace(/\s*[([](?:updating|ongoing|completed?|finished|dropped|hiatus|on hold|end|wn|ln|web novel|light novel)[)\]]|\s*[-–—|]\s*(?:ongoing|completed?)$/gi, "")
  .replace(/^(?:\[?(?:table of contents?|toc|index|novel)\]?\s*[:–—|-]\s*)|\s*[([–—:|-]*\s*\b(?:table of contents?|toc|index|chapter (?:list|index)|main page|masterlist)\b\s*[)\]]?\s*$/gi, "").trim();
/** An abbreviation such as "SOOEW" is nothing anyone would search for. */
const isName = (title) => title.length > 2 && !NOT_BOOKS.test(title) && (/\s/.test(title) || title.length > 9 || /[^\p{Script=Latin}\d\W]/u.test(title));
/** Most posts of a book's category start with the same words; a genre's do not. */
function oneBook(titles) {
  const starts = new Map();
  for (const t of titles) { const k = plainText(t).replace(/[^\p{L}]/gu, "").toLowerCase().slice(0, 6); starts.set(k, (starts.get(k) || 0) + 1); }
  return Math.max(0, ...starts.values()) >= titles.length * 0.7;
}
/** What the titles of a book's chapters share before the chapter number. */
function nameFromChapters(titles) {
  const counts = new Map();
  for (const t of titles) {
    const name = plainText(t).replace(/\s+/g, " ").split(/\s*[-–—:|,([]*\s*\b(?:chapters?|chap|ch|c|episode|ep|vol(?:ume)?|v|part|book|season|prologue|epilogue|extra|side story)\b\.?\s*[\d(:–-]|\s*[-–—:|(\[]*\s*\d/i)[0].trim();
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const [name, n] = [...counts].sort((a, b) => b[1] - a[1])[0] || ["", 0];
  return n >= titles.length * 0.6 ? cleanTitle(name) : "";
}
function fromPages(pages) {
  const covered = new Set();
  const books = [];
  for (const { url, title, html } of pages) {
    const chapters = chaptersInText(parseHtml(`<html><body><div class="entry-content">${html}</div></body></html>`), url);
    const name = cleanTitle(title);
    if (chapters.length < LEAST || !isName(name) || pathOf(url) === "") continue;
    // A page that lists books links to other contents pages, not to one book.
    if (!oneBook(chapters.map((c) => pathOf(c.url).split("/").pop().replace(/\d+/g, ""))) && !oneBook(chapters.map((c) => c.title))
      && new Set(chapters.map(chapterNumber).filter((n) => n !== null)).size < chapters.length * 0.7) continue;
    chapters.forEach((c) => covered.add(pathOf(c.url)));
    books.push({ title: name, url, chapters: chapters.length });
  }
  return { books, covered };
}
/** Adds categories or labels that no contents page covers. */
async function addGroups(books, covered, groups, postsOf) {
  const queue = groups.filter((g) => !NOT_BOOKS.test(g.title));
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (queue.length) {
      const g = queue.shift();
      const posts = await postsOf(g);
      if (posts.length < LEAST || !oneBook(posts.map((p) => p.title))) continue;
      if (posts.filter((p) => covered.has(pathOf(p.url))).length > posts.length / 2) continue;
      // Many blogs label a book by a nickname only: "SClass".
      const full = isName(g.title) && /\s/.test(g.title) ? "" : nameFromChapters(posts.map((p) => p.title));
      const title = isName(full) && full.length > g.title.length ? full : g.title;
      if (isName(title)) books.push({ title, url: g.url, chapters: g.chapters });
    }
  }));
}

async function blogger(origin) {
  const feed = (path) => json(`${origin}/feeds/${path}`).then((r) => r?.data?.feed);
  const root = await feed("posts/summary?alt=json&max-results=0");
  if (!root) return null;
  const link = (e) => e.link?.find((l) => l.rel === "alternate")?.href;
  const pages = ((await feed("pages/default?alt=json&max-results=150"))?.entry || []).filter(link)
    .map((e) => ({ url: link(e), title: e.title?.$t || "", html: e.content?.$t || "" }));
  const { books, covered } = fromPages(pages);
  await addGroups(books, covered, (root.category || []).slice(0, 80).map((c) => ({ title: plainText(c.term), url: `${origin}/search/label/${encodeURIComponent(c.term)}`, term: c.term })), async (g) => {
    const f = await feed(`posts/summary/-/${encodeURIComponent(g.term)}?alt=json&max-results=30`);
    g.chapters = Number(f?.openSearch$totalResults?.$t) || 0;
    return (f?.entry || []).filter(link).map((e) => ({ title: e.title?.$t || "", url: link(e) }));
  });
  return books;
}

async function wordpress(origin) {
  let api = `${origin}/wp-json/wp/v2`;
  let types = (await json(`${api}/types`).catch(() => null))?.data;
  if (!types || types.code) {
    api = `https://public-api.wordpress.com/wp/v2/sites/${new URL(origin).host}`;
    types = (await json(`${api}/types`).catch(() => null))?.data;
  }
  if (!types || types.code) return null;
  for (const type of BOOK_TYPES) {
    if (!types[type]) continue;
    const list = await every(`${api}/${types[type].rest_base || type}?per_page=100&_fields=link,title`);
    // Themes add a sample or two of their own type to blogs that do not use it.
    if (list.length > 4) return list.map((b) => ({ title: cleanTitle(b.title?.rendered) || nameFromPath(b.link), url: b.link }));
  }
  const pages = (await every(`${api}/pages?per_page=100&_fields=link,title,content`))
    .map((p) => ({ url: p.link, title: p.title?.rendered || "", html: p.content?.rendered || "" }));
  const { books, covered } = fromPages(pages);
  const groups = (await every(`${api}/categories?per_page=100&_fields=id,name,count,link`)).filter((c) => c.count >= LEAST).sort((a, b) => b.count - a.count).slice(0, 80);
  await addGroups(books, covered, groups.map((c) => ({ title: plainText(c.name), url: c.link, id: c.id, chapters: c.count })), async (g) =>
    ((await json(`${api}/posts?categories=${g.id}&per_page=30&_fields=link,title,content.protected`))?.data || [])
      .filter((p, _, all) => all.filter((x) => x.content?.protected).length <= all.length / 2) // a locked book is no use
      .map((p) => ({ title: p.title?.rendered || "", url: p.link })));
  const mapped = (await sitemap(origin)) || [];
  return mapped.length > books.length ? mapped : books;
}

/** Books named in a sitemap of their own ("fcn_story-sitemap.xml"). */
async function sitemap(origin) {
  const locs = (xml) => [...(xml || "").matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+)/g)].map((m) => m[1].trim());
  for (const path of ["/sitemap_index.xml", "/sitemap.xml"]) {
    const root = locs((await get(origin + path, 1).catch(() => null))?.text);
    const maps = root.filter((u) => /\.xml$/.test(u) && new RegExp(`(?:^|[/-])(?:${BOOK_TYPES.join("|")})(?:-sitemap)?-?\\d*\\.xml$`).test(u));
    const books = [];
    for (const map of maps) for (const url of locs((await get(map))?.text)) if (pathOf(url).split("/").length > 2) books.push({ title: nameFromPath(url), url });
    // A short list can be asked for its real titles; addresses are often codes.
    if (books.length && books.length <= 60) {
      for (const b of books) {
        const page = await get(b.url, 1).catch(() => null);
        const og = page && parseHtml(page.text).querySelector('meta[property="og:title"], title');
        const title = cleanTitle(og?.getAttribute("content") || og?.textContent || "").split(/\s+[|•»]\s+|\s+[-–—]\s+(?=[^-–—]*$)/)[0].trim();
        if (title.length > 2) b.title = title;
      }
    }
    if (books.length) return books;
  }
  return null;
}

/** Books linked from list pages, for sites without any list of their own. */
async function listed(origin, { pages, book, last = 1, byAddress = false }) {
  const books = new Map();
  for (const page of pages) {
    for (let n = 1; n <= last; n++) {
      const r = await get(origin + page.replace("{n}", n));
      const before = books.size;
      for (const a of r ? parseHtml(r.text).querySelectorAll("a[href]") : []) {
        let url;
        try { url = new URL(a.getAttribute("href"), r.url); } catch { continue; }
        const title = byAddress ? nameFromPath(url.href).replace(/ Translation$/, "") : (a.getAttribute("title") || a.getAttribute("aria-label") || a.textContent || "").replace(/\s+/g, " ").trim();
        if (bare(url.host) !== bare(new URL(r.url).host) || !new RegExp(book).test(url.pathname) || title.length < 3 || /^(?:read|start|continue|explore|view|see)\b/i.test(title)) continue;
        const key = url.origin + url.pathname;
        if (!books.has(key)) books.set(key, { title: cleanTitle(title), url: key });
      }
      if (!page.includes("{n}") || books.size === before) break;
    }
  }
  return [...books.values()];
}

async function collect(site) {
  const own = config.sites[site];
  if (own.books) return own.books.map(([title, url]) => ({ title, url }));
  const home = await get(`https://${site}/`).catch(() => null);
  const { origin } = new URL(home?.url || `https://${site}/`);
  if (own.pages) return listed(origin, own);
  return (await blogger(origin).catch((e) => { if (/blogspot/.test(origin)) throw e; return null; })) || (await wordpress(origin)) || (await sitemap(origin)) || [];
}

const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")).sites : {};
const only = process.argv.slice(2);
const queue = only.length ? only : Object.keys(config.sites);
const sites = only.length ? { ...old } : {};
const notes = [];
await Promise.all(Array.from({ length: 24 }, async () => {
  while (queue.length) {
    const site = queue.shift();
    let books = [];
    let why = "no books found";
    const started = Date.now();
    try { books = await collect(site); } catch (e) { why = e.message; }
    const seen = new Set();
    const list = books.filter((b) => b.title && b.url && !seen.has(b.url) && seen.add(b.url)).map(({ title, url, chapters }) => {
      const u = new URL(url);
      const row = [title.slice(0, 200), u.host === site ? u.pathname + u.search : u.href];
      return chapters ? [...row, chapters] : row;
    }).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    if (process.env.VERBOSE) console.log(`${site} ${list.length} books, ${Math.round((Date.now() - started) / 1000)}s`);
    if (list.length) sites[site] = list;
    else { if (old[site]) sites[site] = old[site]; notes.push(`${site}: ${why}${old[site] ? ", kept the old list" : ""}`); }
  }
}));
const sorted = Object.keys(sites).sort();
writeFileSync(OUT, `{\n"_generated": "by scripts/build-book-list.mjs — do not edit",\n"sites": {\n${sorted.map((s) => `${JSON.stringify(s)}: [\n${sites[s].map((b) => JSON.stringify(b)).join(",\n")}\n]`).join(",\n")}\n}\n}\n`);
console.log(`${sorted.length} sites, ${sorted.reduce((n, s) => n + sites[s].length, 0)} books`);
notes.forEach((n) => console.log(" -", n));
process.exit(0);
