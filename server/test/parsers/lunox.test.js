import test from "node:test";
import assert from "node:assert/strict";
import { tocLunox } from "../../src/parsers/lunox.js";
import { mockSite } from "./_harness.js";

const SITE = "https://lunoxscans.com";
const BOOK = `${SITE}/series/novels/demo`;
const api = (page, id = 7) => `https://api.lunoxscans.com/chapter/query?page=${page}&perPage=100&order=asc&series_id=${id}`;
// Page data as the site embeds it: JSON inside a script string.
const series = (id, slug) => JSON.stringify(JSON.stringify({ series_id: id, series_type: "Novel", seasons: [], series_slug: slug }));
const page = `<script>self.__next_f.push([1,${series(3, "other")}])</script><script>self.__next_f.push([1,${series(7, "demo")}])</script>`;
const row = (n, extra = {}) => ({ chapter_name: `Chapter ${n}`, chapter_title: null, chapter_slug: `chapter-${n}`, price: 0, ...extra });
const answer = (last, ...data) => ({ meta: { last_page: last }, data });

test("lunox: joins the list pages in order and leaves out paid chapters", async (t) => {
  mockSite(t, {
    [BOOK]: page,
    [api(1)]: answer(2, row(0), row(1, { chapter_title: "Salt" }), row("1-5")),
    [api(2)]: answer(2, row(2, { chapter_title: "Chapter 2" }), row(3, { price: 50 }), row(4, { price: null })),
  });
  assert.deepEqual(await tocLunox(BOOK), [
    { url: `${BOOK}/chapter-0`, title: "Chapter 0" },
    { url: `${BOOK}/chapter-1`, title: "Chapter 1: Salt" },
    { url: `${BOOK}/chapter-1-5`, title: "Chapter 1-5" },
    { url: `${BOOK}/chapter-2`, title: "Chapter 2" },
  ]);
});

test("lunox: older addresses and chapter addresses lead to the same book", async (t) => {
  mockSite(t, { [BOOK]: page, [api(1)]: answer(1, row(1)) });
  for (const url of [`${SITE}/series/demo/`, `${BOOK}/chapter-1`]) assert.equal((await tocLunox(url)).length, 1);
});

test("lunox: a list page that cannot be loaded is an error, not a shorter book", async (t) => {
  mockSite(t, { [BOOK]: page, [api(1)]: answer(2, row(1)) });
  await assert.rejects(tocLunox(BOOK), /Incomplete chapter list/);
});

test("lunox: never uses another book's list", async (t) => {
  mockSite(t, { [BOOK]: `<script>self.__next_f.push([1,${series(3, "other")}])</script>`, [api(1, 3)]: answer(1, row(1)) });
  await assert.rejects(tocLunox(BOOK), /did not show this book's details/);
});

test("lunox: a book with only paid chapters returns no chapters", async (t) => {
  mockSite(t, { [BOOK]: page, [api(1)]: answer(1, row(1, { price: 50 })) });
  assert.deepEqual(await tocLunox(BOOK), []);
});
