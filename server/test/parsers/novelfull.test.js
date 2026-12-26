import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelFull } from "../../src/parsers/novelfull.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novelfull.com";
const BOOK = `${SITE}/demo.html`;
const list = (...ns) => `<ul class="list-chapter">${ns.map((n) => `<li><a href="/demo/chapter-${n}.html"> Chapter ${n} </a></li>`).join("")}</ul>`;
const expected = (...ns) => ns.map((n) => ({ url: `${SITE}/demo/chapter-${n}.html`, title: `Chapter ${n}` }));

test("novelfull: reads every list page up to the last one, in order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/other/chapter-9.html">Other book</a>${list(1, 2)}<li class="last"><a href="/demo.html?page=3" data-page="2">Last</a></li>`,
    [`${BOOK}?page=2&per-page=50`]: list(3, 4),
    [`${BOOK}?page=3&per-page=50`]: list(5),
  });
  assert.deepEqual(await tocNovelFull(BOOK), expected(1, 2, 3, 4, 5));
});

test("novelfull: the page picker also gives the page count", async (t) => {
  mockSite(t, {
    [BOOK]: `<select id="indexselect"><option>1</option><option>2</option></select>${list(1)}`,
    [`${BOOK}?page=2&per-page=50`]: list(2),
  });
  assert.deepEqual(await tocNovelFull(BOOK), expected(1, 2));
});

test("novelfull: a list page that stays unreachable is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: `${list(1)}<li class="last"><a href="/demo.html?page=2" data-page="1">Last</a></li>` });
  await assert.rejects(tocNovelFull(BOOK), /1 of 1 pages could not be loaded/);
});

test("novelfull: a last-page link without data-page does not lead past the end", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `${list(1)}<li class="last"><a href="/demo.html?page=2">Last</a></li>`,
    [`${BOOK}?page=2&per-page=50`]: list(2),
  });
  assert.deepEqual(await tocNovelFull(BOOK), expected(1, 2));
  assert.equal(requests.length, 2);
});
