// The default chapter list, for sites without a parser of their own.
import test from "node:test";
import assert from "node:assert/strict";
import { fetchChapterLinks } from "./src/fetcher.js";
import { collectTocLinks, pickChapter, sortChapterLinks } from "./src/fetch/generic.js";
import { parseHtml } from "./src/fetch/html.js";
import { tocFromConfig } from "./src/fetch/genericToc.js";
import { mockSite } from "./test/parsers/_harness.js";

const SITE = "https://unknown.example.com";
const BOOK = `${SITE}/book/demo-tale`;
const AI = "https://nvsxxxqlmxaompwpyfpd.supabase.co/functions/v1/ai-parse";
const range = (from, to) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + i * Math.sign(to - from || 1));
const link = (path, text = path) => `<a href="${path}">${text}</a>`;
const chapters = (from, to) => range(from, to).map((n) => link(`/book/demo-tale/chapter-${n}`, `Chapter ${n}`)).join("");
const pager = (...ns) => `<div class="pagination">${ns.map((n) => link(`/book/demo-tale?page=${n}`, n)).join("")}</div>`;
const list = async (config = null) => (await tocFromConfig(BOOK, config, "")).map((i) => i.url.replace(`${BOOK}/`, ""));
const numbered = (from, to) => range(from, to).map((n) => `chapter-${n}`);

test.beforeEach(() => { process.env.AI_PARSE_DISABLED = "1"; });

test("a list found by its link shape is read to its last page", async (t) => {
  mockSite(t, { [BOOK]: chapters(1, 20) + pager(2, 3), [`${BOOK}?page=2`]: chapters(21, 40), [`${BOOK}?page=3`]: chapters(41, 41) + link("/about", "About") });
  assert.deepEqual(await list(), numbered(1, 41));
});

test("a pager that shows only the next pages is followed to the end", async (t) => {
  mockSite(t, {
    [BOOK]: chapters(1, 10) + pager(2, 3), [`${BOOK}?page=2`]: chapters(11, 20) + pager(1, 3, 4),
    [`${BOOK}?page=3`]: chapters(21, 30) + pager(2, 4), [`${BOOK}?page=4`]: chapters(31, 35) + pager(3),
  });
  assert.deepEqual(await list(), numbered(1, 35));
});

test("more than 60 list pages are all read", async (t) => {
  const pages = Object.fromEntries(range(2, 75).map((p) => [`${BOOK}?page=${p}`, chapters(p * 10 - 9, p * 10)]));
  mockSite(t, { [BOOK]: chapters(1, 10) + pager(2, 75), ...pages });
  assert.equal((await list()).length, 750);
});

test("a list page that cannot be loaded is an error, not a shorter book", async (t) => {
  const book = "https://down.example.com/book/demo-tale"; // failures slow a host down, so not the shared one
  const down = () => new Response("down", { status: 500 });
  mockSite(t, { [book]: chapters(1, 10) + pager(2, 3), [`${book}?page=2`]: chapters(11, 20), [`${book}?page=3`]: down });
  await assert.rejects(tocFromConfig(book, null, ""), /^Error: Incomplete chapter list/);
  await assert.rejects(fetchChapterLinks(book), /^Error: Incomplete chapter list/);
});

test("page counts guessed from text, and pagers of other sections, cannot break a list", async (t) => {
  mockSite(t, { [BOOK]: `${chapters(1, 10)}<div class="pagination">${link("/reviews?page=2", "2")}<a href="/x">Chapters 1-50</a></div>` });
  assert.deepEqual(await list(), numbered(1, 10));
});

test("a latest-chapters box leads to the book's full list", async (t) => {
  mockSite(t, { [BOOK]: chapters(90, 81) + link("/latest/chapters", "Chapters") + link("/book/demo-tale/index", "View all chapters"), [`${BOOK}/index`]: chapters(1, 90) });
  assert.deepEqual(await list(), numbered(1, 90));
});

test("named chapter addresses form a list despite a long menu", async (t) => {
  const menu = range(1, 40).map((n) => link(`/m${"x".repeat(n)}`, `Menu ${n}`)).join("");
  mockSite(t, { [BOOK]: menu + ["1-salt", "2-stone", "3-tea", "4-rain", "5-snow"].map((s) => link(`/book/demo-tale/chapter-${s}`, s)).join("") });
  assert.deepEqual(await list(), ["chapter-1-salt", "chapter-2-stone", "chapter-3-tea", "chapter-4-rain", "chapter-5-snow"]);
});

test("links to the other spelling of the site count; other sites and menu pages do not", () => {
  const doc = parseHtml(["https://www.unknown.example.com/book/a/1", "https://else.example.com/book/a/2", "/author/me", "/author-s-pov/chapter-1", "/login.php"].map((u) => link(u)).join(""));
  assert.deepEqual(collectTocLinks(doc, BOOK, ["a[href]"]).map((i) => i.url), ["https://www.unknown.example.com/book/a/1", `${SITE}/author-s-pov/chapter-1`]);
});

test("newest-first lists are turned around without mixing volumes or misreading names", () => {
  const sorted = (...paths) => sortChapterLinks(paths.map((p) => ({ url: `${SITE}/${p}`, title: "" }))).map((i) => i.url.replace(`${SITE}/`, ""));
  assert.deepEqual(sorted("v2/chapter-2", "v2/chapter-1", "v1/chapter-3", "v1/chapter-2", "v1/chapter-1"), ["v1/chapter-1", "v1/chapter-2", "v1/chapter-3", "v2/chapter-1", "v2/chapter-2"]);
  assert.deepEqual(sorted("monarch-3/chapter-12", "monarch-3/chapter-11", "monarch-3/chapter-2"), ["monarch-3/chapter-2", "monarch-3/chapter-11", "monarch-3/chapter-12"]);
  const volumes = ["v1/chapter-1", "v1/chapter-2", "v1/chapter-3", "v2/chapter-1", "v2/chapter-2"];
  assert.deepEqual(sorted(...volumes), volumes);
});

const mixed = `<div class="chapter-list">${link("/", "Home")}${link("/book/demo-tale/prologue", "Prologue")}${chapters(1, 6)}${link("/book/demo-tale/a-quiet-day", "A quiet day")}${chapters(7, 8)}${link("/book/demo-tale/the-end", "Epilogue")}${link("/book/other/chapter-1", "Chapter 1")}</div>`;
const answer = (content) => ({ choices: [{ message: { content } }] });

test("the AI can take out other books and menus, but no chapter of this book", async (t) => {
  delete process.env.AI_PARSE_DISABLED;
  // Its answer forgets chapter 3, the prologue, the epilogue and the unnumbered chapter.
  mockSite(t, { [BOOK]: mixed, [AI]: answer("[2,3,5,6,7,9,10]") });
  assert.deepEqual(await list(), ["prologue", ...numbered(1, 6), "a-quiet-day", "chapter-7", "chapter-8", "the-end"]);
});

test("without the AI, or with a useless answer, the list stays as found", async (t) => {
  const all = 13;
  mockSite(t, { [BOOK]: mixed });
  assert.equal((await list()).length, all);
  delete process.env.AI_PARSE_DISABLED;
  mockSite(t, { [BOOK]: mixed, [AI]: answer("[2]") });
  assert.equal((await list()).length, all);
});

test("a chapter split in two blocks keeps both", () => {
  const p = (w, n) => range(1, n).map((i) => `<p>${w} line ${i} is an invented sentence used only for testing.</p>`).join("");
  const { html } = pickChapter(parseHtml(`<body><div class="x"><div class="t">${p("First", 60)}</div><div>Advert</div><div class="t">${p("Second", 4)}</div></div></body>`));
  assert.match(html, /First line 60/);
  assert.match(html, /Second line 4/);
});

test("list pages counted from 0 are all read", async (t) => {
  const page = (n) => `${SITE}/list.php?page=${n}&book=demo-tale`;
  const pages = `<div class="pagination"><a href="${page(1)}">2</a><a href="${page(2)}">3</a></div>`;
  mockSite(t, { [`${BOOK}.html`]: chapters(1, 10) + pages, [page(1)]: chapters(11, 20), [page(2)]: chapters(21, 30) });
  assert.equal((await tocFromConfig(`${BOOK}.html`, null, "")).length, 30);
});

test("a landing page listing only other books gives way to the book's own list page", async (t) => {
  const others = `<ul class="list">${range(1, 8).map((n) => link(`/n/other-${n}`, `Other ${n}`)).join("")}</ul>`;
  mockSite(t, { [BOOK]: others + link("/book/demo-tale/all.html", "点击阅读"), [`${BOOK}/all.html`]: `<ul class="list">${chapters(1, 3)}</ul>` });
  assert.deepEqual(await list({ toc: ["ul.list a"] }), numbered(1, 3));
});

test("the AI cannot take interludes out of a list whose addresses do not name the book", async (t) => {
  delete process.env.AI_PARSE_DISABLED;
  const posts = ["prologue", "chapter-1", "interlude-rats", "a-quiet-day", "chapter-2", "chapter-3", "epilogue"];
  const html = posts.map((p, i) => link(`/2016/0${i + 1}/0${i + 1}/${p}/`, p.replaceAll("-", " "))).join("");
  mockSite(t, { [`${SITE}/contents/`]: `<div class="chapter-list">${html}${link("/contents/?share=x", "Share")}</div>`, [AI]: answer("[1,4,5,2]") });
  const items = await tocFromConfig(`${SITE}/contents/`, null, "");
  assert.deepEqual(items.map((i) => i.url.split("/").at(-2)), posts);
});

test("interludes and epilogues beside numbered chapters stay in, on every list page", async (t) => {
  const posts = (...names) => names.map((n) => link(`/2016/01/0${n.length % 9}/${n}/`, n.replaceAll("-", " "))).join("");
  mockSite(t, {
    [`${SITE}/tale/`]: `${link("/about/", "About")}${posts("prologue", "chapter-1", "interlude-rats", "a-quiet-day", "chapter-2", "chapter-3")}<div class="pagination"><a href="/tale/?page=2">2</a></div>`,
    [`${SITE}/tale/?page=2`]: posts("chapter-4", "a-loud-day", "chapter-5", "epilogue"),
  });
  const items = await tocFromConfig(`${SITE}/tale/`, null, "");
  assert.deepEqual(items.map((i) => i.url.split("/").at(-2)), ["prologue", "chapter-1", "interlude-rats", "a-quiet-day", "chapter-2", "chapter-3", "chapter-4", "a-loud-day", "chapter-5", "epilogue"]);
});

test("a read button does not name the chapter it leads to", () => {
  const doc = parseHtml(link("/book/demo-tale/chapter-1", "Start Reading") + chapters(1, 2));
  assert.deepEqual(collectTocLinks(doc, BOOK, ["a[href]"]).map((i) => i.title), ["Chapter 1", "Chapter 2"]);
});

test("the book's own page is Chapter 1 on a site without a parser", async (t) => {
  const own = async (page) => {
    mockSite(t, { [BOOK]: page });
    return (await fetchChapterLinks(BOOK)).map((i) => [i.url.replace(SITE, ""), i.title]);
  };
  const expected = [["/book/demo-tale", ""], ...range(1, 6).map((n) => [`/book/demo-tale/chapter-${n}`, `Chapter ${n}`])];
  assert.deepEqual(await own(chapters(1, 6)), expected);
  // The page links to itself in the middle and at the end of its own list.
  assert.deepEqual(await own(chapters(1, 3) + link("/book/demo-tale", "Demo Tale") + chapters(4, 6) + link("/book/demo-tale/", "Contents")), expected);
});

test("a pasted chapter link keeps its place in the list", async (t) => {
  mockSite(t, { [`${BOOK}/chapter-3`]: chapters(1, 6) });
  const items = await fetchChapterLinks(`${BOOK}/chapter-3`);
  assert.deepEqual(items.map((i) => i.url.replace(`${BOOK}/`, "")), numbered(1, 6));
});

// Last: after an outage the AI is left alone for two minutes.
test("an AI outage leaves the list as found and is not asked again right away", async (t) => {
  delete process.env.AI_PARSE_DISABLED;
  const requests = mockSite(t, { [BOOK]: mixed, [AI]: () => new Response("down", { status: 502 }) });
  assert.equal((await list()).length, 13);
  assert.equal((await list()).length, 13);
  assert.equal(requests.filter((r) => r.url === AI).length, 1);
});

test("release dates inside a link are not part of the chapter's name", () => {
  const doc = parseHtml(`<ul class="x"><li><a href="/t/chapter-1"><span class="name">Chapter 1</span><span class="c-date">30-08-2026</span></a></li></ul>`);
  assert.deepEqual(collectTocLinks(doc, `${SITE}/t`, [".x a"]).map((i) => i.title), ["Chapter 1"]);
});

test("a first-chapter button above a newest-first list, and ids that start with digits, keep the order right", () => {
  const items = (...paths) => paths.map((p) => ({ url: `${SITE}/t/${p}`, title: "" }));
  const order = (list) => sortChapterLinks(list).map((i) => i.url.split("/").pop());
  assert.deepEqual(order(items("chapter-1", "chapter-5", "chapter-4", "chapter-3", "chapter-2")), [1, 2, 3, 4, 5].map((n) => `chapter-${n}`));
  const ids = [3, 2, 1].map((n) => ({ url: `${SITE}/t/chapter/65f8efdb60${n}`, title: `Chapter ${n}` }));
  assert.deepEqual(sortChapterLinks(ids).map((i) => i.title), ["Chapter 1", "Chapter 2", "Chapter 3"]);
});

test("the Fictioneer theme's locked chapters are left out", async (t) => {
  const li = (n, cls = "") => `<li class="chapter-group__list-item ${cls}">${link(`/chapter/tale-${n}`, `Chapter ${n}`)}</li>`;
  mockSite(t, { [BOOK]: `<section class="story__chapters"><ol>${range(1, 6).map((n) => li(n)).join("")}${li(7, "_password")}</ol></section>` });
  assert.equal((await tocFromConfig(BOOK, null, "")).length, 6);
});

test("a pager is followed whatever its class names are", async (t) => {
  const pages = `<div class="zz-1">${link("/book/demo-tale?chapters_page=2#list", "2")}${link("/book/demo-tale?chapters_page=4#list", "Last")}${link("/book/demo-tale?order=desc", "Newest")}</div>`;
  mockSite(t, {
    [BOOK]: chapters(1, 10) + pages,
    ...Object.fromEntries([2, 3, 4].map((p) => [`${BOOK}?chapters_page=${p}`, chapters(p * 10 - 9, p * 10)])),
  });
  assert.deepEqual(await list(), numbered(1, 40));
});

test("a catalogue link that names the book by its number leads to the list", async (t) => {
  const page = (p) => range(p * 10 - 9, p * 10).map((n) => link(`/read/Demo_2100000385/Chapter-${n}_76${n}`, `Chapter ${n}`)).join("");
  mockSite(t, {
    [`${SITE}/book_info/2100000385/Demo-Tale`]: link("/catalog/2100000385", "Catalogue ( 30   Chapters )") + link("/read/Demo_2100000385/Chapter-1_761", "Read Now"),
    [`${SITE}/catalog/2100000385`]: page(1) + link("/catalog/2100000385/2", "2") + link("/catalog/2100000385/3", "3"),
    [`${SITE}/catalog/2100000385/2`]: page(2),
    [`${SITE}/catalog/2100000385/3`]: page(3),
  });
  const items = await tocFromConfig(`${SITE}/book_info/2100000385/Demo-Tale`, null, "");
  assert.deepEqual(items.map((i) => i.title), range(1, 30).map((n) => `Chapter ${n}`));
});

test("a list the page loads on its own is read", async (t) => {
  mockSite(t, {
    [BOOK]: `<div data-novel-id="demo"></div>${chapters(1, 30)}`,
    [`${SITE}/ajax/chapter-archive?novelId=demo`]: `<div><template>${chapters(1, 90)}</template></div>`,
  });
  assert.deepEqual(await list(), numbered(1, 90));
});

test("a validated ajax list wins over a long paginated crawl and opens the reader", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `<div data-book-id="demo"></div>${chapters(1, 10)}${pager(2, 10)}`,
    [`${SITE}/ajax-chapter-list?novelId=demo`]: chapters(1, 100),
  });
  const emitted = [];
  const items = await tocFromConfig(BOOK, null, "", null, { emit: (batch) => emitted.push(batch.length) });
  assert.deepEqual(items.map((i) => i.url.replace(`${BOOK}/`, "")), numbered(1, 100));
  assert.ok(emitted.includes(100), "validated ajax items are emitted early");
  assert.ok(requests.some((r) => r.url === `${SITE}/ajax-chapter-list?novelId=demo`));
  assert.ok(!requests.some((r) => r.url.includes("?page=")), "no paginated crawl");
});

test("a short ajax list is rejected and the paginated crawl is used", async (t) => {
  const pages = Object.fromEntries(range(2, 10).map((p) => [`${BOOK}?page=${p}`, chapters(p * 10 - 9, p * 10)]));
  const requests = mockSite(t, {
    [BOOK]: `<div data-novel-id="demo"></div>${chapters(1, 10)}${pager(2, 10)}`,
    [`${SITE}/ajax/chapter-archive?novelId=demo`]: chapters(1, 20), // pager implies 100
    ...pages,
  });
  assert.deepEqual(await list(), numbered(1, 100));
  assert.ok(requests.some((r) => r.url === `${BOOK}?page=2`), "fell back to the crawl");
});

test("an ajax list for another book is rejected", async (t) => {
  const other = range(1, 30).map((n) => link(`/book/other-tale/chapter-${n}`, `Chapter ${n}`)).join("");
  mockSite(t, {
    [BOOK]: `<div data-story-id="demo"></div>${chapters(1, 10)}${pager(2, 3)}`,
    [`${SITE}/ajax/chapter-archive?novelId=demo`]: other,
    [`${BOOK}?page=2`]: chapters(11, 20),
    [`${BOOK}?page=3`]: chapters(21, 30),
  });
  assert.deepEqual(await list(), numbered(1, 30));
});

test("a JSON ajax list found from a script book id is read", async (t) => {
  mockSite(t, {
    [BOOK]: `${chapters(1, 3)}<script>var novelId = "demo";</script>`,
    [`${SITE}/ajax/chapters?novelId=demo`]: {
      chapters: range(1, 40).map((n) => ({ slug: `chapter-${n}`, name: `Chapter ${n}` })),
    },
  });
  assert.deepEqual(await list(), numbered(1, 40));
});

test("a data-list-url JSON list is read", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `<div data-list-url="/api/chapter-list?bookId=demo"></div>${chapters(1, 30)}`,
    [`${SITE}/api/chapter-list?bookId=demo`]: range(1, 45).map((n) => ({ href: `/book/demo-tale/chapter-${n}`, title: `Chapter ${n}` })),
  });
  assert.deepEqual(await list(), numbered(1, 45));
  assert.ok(requests.some((r) => r.url === `${SITE}/api/chapter-list?bookId=demo`));
});

test("a relative chapter-list address in a script is probed when the page list is weak", async (t) => {
  mockSite(t, {
    [BOOK]: `${chapters(1, 3)}<script>fetch("chapter-list?novelId=demo")</script>`,
    [`${SITE}/book/chapter-list?novelId=demo`]: chapters(1, 25),
  });
  assert.deepEqual(await list(), numbered(1, 25));
});

test("a strong complete single-page list skips the ajax probe", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `${chapters(1, 30)}<script>fetch("/ajax/chapters?novelId=demo")</script>`,
    [`${SITE}/ajax/chapters?novelId=demo`]: chapters(1, 90),
  });
  assert.deepEqual(await list(), numbered(1, 30));
  assert.ok(!requests.some((r) => r.url.includes("/ajax/")), "ajax endpoint not probed");
});

test("a list kept only in the page's scripts is read", async (t) => {
  mockSite(t, { [BOOK]: `<p>Loading</p><script>push("${range(1, 12).map((n) => `{\\"href\\":\\"/book/demo-tale/chapter-${n}\\"}`).join(",")}")</script>` });
  assert.deepEqual(await list(), numbered(1, 12));
});

const FULL = (n) => `<html><body><p>Chapter ${n}</p>${"<p>An invented sentence for testing only.</p>".repeat(30)}</body></html>`;

test("a page with only the first and latest chapters is filled in by number", async (t) => {
  mockSite(t, { [BOOK]: chapters(1, 5) + chapters(58, 60), ...Object.fromEntries(range(6, 57).map((n) => [`${BOOK}/chapter-${n}`, FULL(n)])) });
  assert.deepEqual(await list(), numbered(1, 60));
});

test("when the chapters between cannot be found, the list is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: chapters(1, 5) + chapters(58, 60) });
  await assert.rejects(tocFromConfig(BOOK, null, ""), /^Error: Incomplete chapter list: only 8 of about 60/);
});

test("one odd number in a long list does not make it look short", async (t) => {
  mockSite(t, { [BOOK]: chapters(1, 250) + link("/book/demo-tale/chapter-9000", "Chapter 9000") });
  assert.equal((await list()).length, 251);
});

test("a novel site built on WordPress is not mistaken for a blog", async (t) => {
  const menu = ["/genres/action", "/novel-tag/magic", "/book/other-tale"].map((p) => link(p)).join("");
  mockSite(t, {
    [BOOK]: `<link href="/wp-content/x.css"><main>${menu}${chapters(1, 10)}${link("/book/demo-tale?chapters_page=2", "2")}</main>`,
    [`${BOOK}?chapters_page=2`]: `<main>${menu}${chapters(11, 20)}</main>`,
  });
  const urls = (await fetchChapterLinks(BOOK)).map((i) => i.url.replace(`${BOOK}/`, ""));
  assert.deepEqual(urls, [BOOK, ...numbered(1, 20)]);
});

test("a link copied with our own proxy in front is read as the page itself", async (t) => {
  mockSite(t, { [BOOK]: chapters(1, 10) });
  const pasted = `https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=${encodeURIComponent(BOOK)}`;
  assert.equal((await fetchChapterLinks(pasted))[1].url, `${BOOK}/chapter-1`);
});

test("hrefs wrapped in literal quotes and escaped newlines are cleaned (Tapas)", () => {
  const doc = parseHtml(`<a href='\\"/episode/3618438/\\"'>Episode 1</a><a href='"/episode/3618439/"\\n'>Episode 2</a>`);
  const out = collectTocLinks(doc, "https://m.tapas.io/series/soul-forged-novel/info", ["a"]);
  assert.deepEqual(out.map((i) => i.url), [
    "https://m.tapas.io/episode/3618438/",
    "https://m.tapas.io/episode/3618439/",
  ]);
});
