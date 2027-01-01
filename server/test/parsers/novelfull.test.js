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

test("novelfull: big books read the site's chapter-list endpoint, not full pages", async (t) => {
  // Monster Paradise (1 Jan 2027): 49 full pages took ~96 s, past the live
  // reader's 90 s server wait; /ajax-chapter-list answers rows alone.
  const rows = (...ns) => ns.map((n) => `<li><a href="/demo/chapter-${n}.html">Chapter ${n}</a></li>`).join("");
  const requests = mockSite(t, {
    [BOOK]: `<div id="list-chapter" data-novel-id="218" data-total-page="3" data-total-chapters="5" data-list-url="/ajax-chapter-list"><ul id="idData">${rows(1, 2)}</ul></div>`,
    [`${SITE}/ajax-chapter-list?novelId=218&page=2`]: { code: 200, html: rows(3, 4) },
    [`${SITE}/ajax-chapter-list?novelId=218&page=3`]: { code: 200, html: rows(5) },
  });
  assert.deepEqual(await tocNovelFull(BOOK), expected(1, 2, 3, 4, 5));
  assert.ok(!requests.some((r) => r.url.includes("per-page")), "no full-page crawl");
});

test("novelfull: a refused chapter-list endpoint falls back to full pages", async (t) => {
  const rows = (...ns) => ns.map((n) => `<li><a href="/demo/chapter-${n}.html">Chapter ${n}</a></li>`).join("");
  mockSite(t, {
    [BOOK]: `<div id="list-chapter" data-novel-id="218" data-total-page="2" data-total-chapters="3" data-list-url="/ajax-chapter-list"><ul id="idData">${rows(1, 2)}</ul></div>`,
    [`${SITE}/ajax-chapter-list?novelId=218&page=2`]: { code: 404, html: "", message: "Novel not found." },
    [`${BOOK}?page=2&per-page=50`]: list(3),
  });
  assert.deepEqual(await tocNovelFull(BOOK), expected(1, 2, 3));
});

test("novelfull: a last-page link without data-page does not lead past the end", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `${list(1)}<li class="last"><a href="/demo.html?page=2">Last</a></li>`,
    [`${BOOK}?page=2&per-page=50`]: list(2),
  });
  assert.deepEqual(await tocNovelFull(BOOK), expected(1, 2));
  assert.equal(requests.length, 2);
});
