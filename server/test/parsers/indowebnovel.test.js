import test from "node:test";
import assert from "node:assert/strict";
import { fetchChapterLinks } from "../../src/fetcher.js";
import { tocIndowebnovelId } from "../../src/parsers/indowebnovel.js";
import { mockSite } from "./_harness.js";

const SITE = "https://indowebnovel.id";
const BOOK = `${SITE}/series/demo-book/`;
const API = `${SITE}/wp-json/wp/v2`;
const post = (n) => ({
  link: `${SITE}/demo-book-chapter-${n}-bahasa-indonesia/`,
  title: { rendered: `Demo Book \n Chapter ${n} \n Bahasa Indonesia` },
});
const pageOf = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => post(from + i));
const postsUrl = (page) =>
  `${API}/posts?categories=7&per_page=100&page=${page}&orderby=date&order=asc&_fields=link,title`;

test("indowebnovel.id: emits page 1 opening chapters, then the parallel rest, count exact", async (t) => {
  const requests = mockSite(t, {
    [`${API}/categories?slug=demo-book&_fields=id,slug,count`]:
      [{ id: 7, slug: "demo-book", count: 205 }],
    [postsUrl(1)]: pageOf(0, 99),
    [postsUrl(2)]: pageOf(100, 199),
    [postsUrl(3)]: pageOf(200, 204),
  });
  const batches = [];
  const items = await tocIndowebnovelId(BOOK, {
    emit: (batch) => batches.push(batch.map((i) => i.title)),
  });
  assert.equal(items.length, 205);
  assert.equal(items[0].title, "Demo Book Chapter 0 Bahasa Indonesia");
  assert.equal(items.at(-1).title, "Demo Book Chapter 204 Bahasa Indonesia");
  // First batch is the contiguous opening page, before later pages emit.
  assert.equal(batches[0].length, 100);
  assert.equal(batches[0][0], "Demo Book Chapter 0 Bahasa Indonesia");
  assert.equal(batches[0].at(-1), "Demo Book Chapter 99 Bahasa Indonesia");
  assert.deepEqual(batches.flat(), items.map((i) => i.title));
  // The 1.3 MB series page is never fetched.
  assert.ok(!requests.some((r) => r.url === BOOK));
});

test("indowebnovel.id: no category with the series slug leaves the generic list to decide", async (t) => {
  mockSite(t, {
    [`${API}/categories?slug=demo-book&_fields=id,slug,count`]: [],
  });
  assert.deepEqual(await tocIndowebnovelId(BOOK), []);
  assert.deepEqual(await tocIndowebnovelId(`${SITE}/demo-book-chapter-1/`), []);
  assert.deepEqual(await tocIndowebnovelId("https://indowebnovel.com/series/demo-book/"), []);
});

test("indowebnovel.id: pages that do not add up to the category count are a plain failure", async (t) => {
  mockSite(t, {
    [`${API}/categories?slug=demo-book&_fields=id,slug,count`]:
      [{ id: 7, slug: "demo-book", count: 150 }],
    [postsUrl(1)]: pageOf(0, 99),
    [postsUrl(2)]: pageOf(100, 119), // 120 of the promised 150
  });
  await assert.rejects(tocIndowebnovelId(BOOK), /promised 150 chapters, pages gave 120/);
});

test("indowebnovel.id: a failed REST page falls back to the complete generic series list", async (t) => {
  const row = (n) =>
    `<li><a href="/demo-book-chapter-${n}-bahasa-indonesia/"><span>Demo Book Chapter ${n} Bahasa Indonesia</span><span class="date">February 21, 2022</span></a></li>`;
  mockSite(t, {
    [`${API}/categories?slug=demo-book&_fields=id,slug,count`]:
      [{ id: 7, slug: "demo-book", count: 150 }],
    [postsUrl(1)]: pageOf(0, 99),
    [postsUrl(2)]: () => new Response("down", { status: 503 }),
    [BOOK]: `<ul class="series-chapterlists">${[2, 1, 0].map(row).join("")}</ul>`,
  });
  const batches = [];
  const items = await fetchChapterLinks(BOOK, "", {
    emit: (batch) => batches.push(batch.map((i) => i.url)),
  });
  // Generic list is authoritative and complete; the REST preview of the
  // same opening chapters is deduped, not duplicated.
  assert.deepEqual(items.map((i) => i.title), [0, 1, 2].map(
    (n) => `Demo Book Chapter ${n} Bahasa Indonesia`));
  assert.equal(batches[0].length, 100);
  assert.equal(new Set(batches.flat()).size, batches.flat().length);
});

test("indowebnovel.com: the alias reads the same book through the .id API", async (t) => {
  const requests = mockSite(t, {
    [`${API}/categories?slug=demo-book&_fields=id,slug,count`]:
      [{ id: 7, slug: "demo-book", count: 3 }],
    [postsUrl(1)]: pageOf(0, 2),
  });
  const items = await tocIndowebnovelId("https://indowebnovel.com/series/demo-book/");
  assert.deepEqual(items.map((i) => i.url), pageOf(0, 2).map((p) => p.link));
  // The .com origin is never fetched — it empty-replies from datacenter
  // egress while .id answers (2 Jan 2027).
  assert.ok(!requests.some((r) => r.url.includes("indowebnovel.com")));
});
