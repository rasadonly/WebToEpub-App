import test from "node:test";
import assert from "node:assert/strict";
import { tocScribbleHub } from "../../src/parsers/scribblehub.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://www.scribblehub.com/series/7/demo/";
const url = (n) => `https://www.scribblehub.com/read/7-demo/chapter/${n}/`;
const links = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => `<a class="toc_a" href="${url(from - i)}">Chapter ${from - i}</a>`).join("");
const expected = (count) => Array.from({ length: count }, (_, i) => ({ url: url(i + 1), title: `Chapter ${i + 1}` }));

test("scribblehub: joins the newest-first pages into reading order", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `<span class="cnt_toc">17</span><a href="/read/8-other/chapter/1/">Other book</a>${links(17, 3)}`,
    [`${BOOK}?toc=2`]: links(2, 1),
  });
  assert.deepEqual(await tocScribbleHub(`${BOOK}?toc=2`), expected(17));
  assert.equal(requests.length, 2);
});

test("scribblehub: without a chapter count it stops at the first empty page", async (t) => {
  mockSite(t, { [BOOK]: links(4, 3), [`${BOOK}?toc=2`]: links(3, 1), [`${BOOK}?toc=3`]: "<p>No chapters</p>" });
  assert.deepEqual(await tocScribbleHub(BOOK), expected(4));
});

test("scribblehub: a page that stays unreachable is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: `<span class="cnt_toc">31</span>${links(31, 17)}`, [`${BOOK}?toc=3`]: links(1, 1) });
  await assert.rejects(tocScribbleHub(BOOK), /^Error: Incomplete chapter list: .*please try again$/);
});

test("scribblehub: a count higher than the list still ends normally", async (t) => {
  mockSite(t, { [BOOK]: `<span class="cnt_toc">16</span>${links(15, 1)}`, [`${BOOK}?toc=2`]: "<p>No chapters</p>" });
  assert.deepEqual(await tocScribbleHub(BOOK), expected(15));
});
