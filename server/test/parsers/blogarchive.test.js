// WordPress categories, Blogger labels, and contents pages of blogs.
import test from "node:test";
import assert from "node:assert/strict";
import { tocBlogArchive, tocBlogPage } from "../../src/parsers/blogarchive.js";
import { fetchChapterLinks } from "../../src/fetcher.js";
import { mockSite } from "./_harness.js";

const post = (site, n, day = n) => ({ link: `${site}/2026/01/tale-${n}/`, title: { rendered: `Tale &#8211; Chapter ${n}` }, date: `2026-01-${String(day).padStart(2, "0")}T10:00:00`, slug: `tale-${n}` });
const listing = (api, kind, id, page = 1) => `${api}/posts?${kind}=${id}&per_page=100&page=${page}&orderby=date&order=asc&_fields=link,title,date,slug`;
const urls = (items) => items.map((i) => new URL(i.url).pathname);

test("a WordPress category gives every post, oldest first, with its volumes", async (t) => {
  const site = "https://tales-a.example.com";
  const api = `${site}/wp-json/wp/v2`;
  mockSite(t, {
    [`${api}/categories?slug=tale&_fields=id,count`]: [{ id: 7, count: 2 }],
    [`${api}/categories?parent=7&per_page=100&_fields=id,count`]: [{ id: 8, count: 2 }],
    [listing(api, "categories", 7)]: [post(site, 1), post(site, 4)],
    [listing(api, "categories", 8)]: [post(site, 2), post(site, 3)],
  });
  const items = await tocBlogArchive(`${site}/category/novels/tale/page/2/`);
  assert.deepEqual(urls(items), [1, 2, 3, 4].map((n) => `/2026/01/tale-${n}/`));
  assert.equal(items[0].title, "Tale – Chapter 1");
});

test("a WordPress.com blog is read through the central API, and backward dates are turned round", async (t) => {
  const site = "https://tales-b.wordpress.com";
  const api = "https://public-api.wordpress.com/wp/v2/sites/tales-b.wordpress.com";
  mockSite(t, {
    [`${api}/tags?slug=tale&_fields=id,count`]: [{ id: 3, count: 3 }],
    [listing(api, "tags", 3)]: [post(site, 3, 1), post(site, 2, 2), post(site, 1, 3)],
  });
  assert.deepEqual(urls(await tocBlogArchive(`${site}/tag/tale/`)), [1, 2, 3].map((n) => `/2026/01/tale-${n}/`));
});

test("a category page that cannot be read whole is an error, not a shorter book", async (t) => {
  const site = "https://tales-c.example.com";
  const api = `${site}/wp-json/wp/v2`;
  mockSite(t, {
    [`${api}/categories?slug=tale&_fields=id,count`]: [{ id: 7, count: 150 }],
    [`${api}/categories?parent=7&per_page=100&_fields=id,count`]: [],
    [listing(api, "categories", 7)]: [post(site, 1)],
  });
  await assert.rejects(fetchChapterLinks(`${site}/category/tale/`), /^Error: Incomplete chapter list/);
});

test("a Blogger label is read to its end even when pages come back short", async (t) => {
  const site = "https://tales-d.blogspot.com";
  const feed = (from) => `${site}/feeds/posts/summary/-/A%20Tale?alt=json&orderby=published&max-results=150&start-index=${from}`;
  const entry = (n) => ({ title: { $t: `Chapter ${n}` }, published: { $t: `2026-01-0${n}T10:00:00.000+05:30` }, link: [{ rel: "self", href: "x" }, { rel: "alternate", href: `${site}/2026/01/c${n}.html` }] });
  const reply = (...ns) => ({ feed: { openSearch$totalResults: { $t: "3" }, entry: ns.map(entry) } });
  mockSite(t, { [feed(1)]: reply(3, 2), [feed(3)]: reply(1) });
  assert.deepEqual(urls(await tocBlogArchive(`${site}/search/label/A%20Tale?max-results=20`)), [1, 2, 3].map((n) => `/2026/01/c${n}.html`));
});

test("a contents page counts only the links in its own text", async (t) => {
  const site = "https://tales-e.blogspot.com";
  const page = `${site}/p/tale.html`;
  const a = (path, text) => `<a href="${path}">${text}</a>`;
  mockSite(t, {
    [page]: `<meta name="generator" content="blogger"><div class="widget Blog"><div class="post-body">${a("/2026/01/art.html", "Illustrations")}${
      [1, 2, 3, 4, 5].map((n) => a(`/2026/01/tale-${n}.html`, `Chapter ${n}`)).join("")}${a("/2026/02/end.html", "Epilogue")}${a("/p/about-us.html", "About us")}</div></div>
      <div class="widget PopularPosts">${a("/2025/05/other-chapter-9.html", "Other book, chapter 9")}</div>`,
    [`${site}/p/one.html`]: `<meta name="generator" content="blogger"><div class="post-body">A page of text. ${a("/2026/01/tale-1.html", "Chapter 1")}</div>`,
  });
  const names = (await tocBlogPage(page)).map((i) => i.title);
  assert.deepEqual(names, ["Illustrations", "Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4", "Chapter 5", "Epilogue"]);
  assert.deepEqual(await tocBlogPage(`${site}/p/one.html`), []);
});

test("a category the blog finds only in its full list is still read whole", async (t) => {
  const site = "https://tales-f.wordpress.com";
  const api = "https://public-api.wordpress.com/wp/v2/sites/tales-f.wordpress.com";
  mockSite(t, {
    [`${api}/categories?slug=tale&_fields=id,count`]: [],
    [`${api}/categories?per_page=100&orderby=count&order=desc&_fields=id,count,slug`]: [{ id: 1, count: 9, slug: "other" }, { id: 7, count: 2, slug: "tale" }],
    [`${api}/categories?parent=7&per_page=100&_fields=id,count`]: [],
    [listing(api, "categories", 7)]: [post(site, 1), post(site, 2)],
  });
  assert.equal((await tocBlogArchive(`${site}/category/tale/`)).length, 2);
});

test("a contents page of scheduled chapter rows gives only the released ones", async (t) => {
  const site = "https://tales-h.blogspot.com";
  const page = `${site}/p/tale.html?m=1`;
  const row = (n, release) => `<div class="chapter-row" data-release="${release}" data-title="Chapter ${n}" data-url="${site}/2026/04/chapter-${n}.html"></div>`;
  mockSite(t, { [page]: `<meta name="generator" content="blogger"><div class="post-body">${
    [1, 2, 3, 4, 5].map((n) => row(n, "2026-01-01T16:30:00Z")).join("")}${row(6, "2999-01-01T16:30:00Z")}</div>` });
  assert.deepEqual((await tocBlogPage(page)).map((i) => i.title), [1, 2, 3, 4, 5].map((n) => `Chapter ${n}`));
});

test("contents rows hidden in data-href, onclick and javascript: links are read, scheduled and locked are not", async (t) => {
  const site = "https://tales-i.blogspot.com";
  const page = `${site}/p/tale.html?m=1`;
  const rows = [
    ...[1, 2].map((n) => `<div data-href="/2026/04/chapter-${n}.html?m=1" data-title="Chapter ${n}"></div>`),
    ...[3, 4].map((n) => `<div onclick="location.href='/2026/04/chapter-${n}.html'">Chapter ${n}</div>`),
    `<a href="javascript:location.href='/2026/04/chapter-5.html'">Chapter 5</a>`,
    `<div data-url="/2026/04/chapter-6.html" data-date="2999-01-01" data-title="Chapter 6"></div>`,
    `<div class="chapter-row locked" data-url="/2026/04/chapter-7.html" data-title="Chapter 7"></div>`,
  ].join("");
  mockSite(t, { [page]: `<meta name="generator" content="blogger"><div class="post-body">${rows}</div>` });
  const items = await tocBlogPage(page);
  assert.deepEqual(items.map((i) => i.title), [1, 2, 3, 4, 5].map((n) => `Chapter ${n}`));
  assert.ok(items.every((i) => !i.url.includes("m=1")), "mobile parameter stripped");
});

test("a mobile contents page without its list is read at the plain address", async (t) => {
  const site = "https://tales-j.blogspot.com";
  const list = [1, 2, 3, 4, 5].map((n) => `<a href="/2026/04/chapter-${n}.html">Chapter ${n}</a>`).join("");
  mockSite(t, {
    [`${site}/p/tale.html?m=1`]: `<meta name="generator" content="blogger"><div class="post-body">Read on desktop.</div>`,
    [`${site}/p/tale.html`]: `<meta name="generator" content="blogger"><div class="post-body">${list}</div>`,
  });
  assert.deepEqual((await tocBlogPage(`${site}/p/tale.html?m=1`)).map((i) => i.title), [1, 2, 3, 4, 5].map((n) => `Chapter ${n}`));
});

test("an unknown site's chapter rows hidden in data-url are read whole", async (t) => {
  const site = "https://tales-k.example.com";
  const page = `${site}/book/tale/`;
  const rows = [1, 2, 3, 4, 5, 6].map((n) =>
    `<div class="row" data-url="/book/tale/chapter-${n}/" data-title="Chapter ${n}"></div>`).join("");
  mockSite(t, { [page]: `<html><body><h1>Tale</h1>${rows}</body></html>` });
  const items = await fetchChapterLinks(page);
  assert.deepEqual(items.map((i) => i.title), ["", "Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4", "Chapter 5", "Chapter 6"]);
});

test("a chapter whose first link is only a picture keeps its name", async (t) => {
  const page = "https://tales-g.example.com/tale/";
  mockSite(t, { [page]: `<link href="/wp-content/x.css"><div class="entry-content"><a href="/2026/01/01/c1/"><img src="a.jpg"></a>${
    [1, 2, 3, 4, 5].map((n) => `<a href="/2026/01/01/c${n}/">Chapter ${n}</a>`).join("")}<a href="/">Home</a></div>` });
  assert.deepEqual((await tocBlogPage(page)).map((i) => i.title), [1, 2, 3, 4, 5].map((n) => `Chapter ${n}`));
});
