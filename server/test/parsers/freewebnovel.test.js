import test from "node:test";
import assert from "node:assert/strict";
import { bodyFreeWebNovel, tocFreeWebNovel } from "../../src/parsers/freewebnovel.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://freewebnovel.com/novel/demo-book";
const page = (...links) => `<a href="/novel/demo-book/chapter-4">Latest</a><ul id="idData">${links.map((l) => `<li>${l}</li>`).join("")}</ul>`;
const pages = {
  [BOOK]: `${page(`<a href="/novel/demo-book/chapter-1">One</a>`, `<a href="/novel/demo-book/chapter-2" title="Two"></a>`)}<select id="indexselect"><option>1</option><option>2</option></select>`,
  [`${BOOK}?page=2`]: page(`<a href="/novel/demo-book/chapter-3">Three</a>`),
};

test("freewebnovel: reads every list page, also from an old .html address", async (t) => {
  mockSite(t, pages);
  const expected = [["1", "One"], ["2", "Two"], ["3", "Three"]].map(([n, title]) => ({ url: `${BOOK}/chapter-${n}`, title }));
  assert.deepEqual(await tocFreeWebNovel(`${BOOK}/?page=2`), expected);
  assert.deepEqual(await tocFreeWebNovel("https://freewebnovel.com/demo-book.html"), expected);
});

test("freewebnovel: a list page that never loads is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: pages[BOOK] });
  await assert.rejects(tocFreeWebNovel(BOOK), /Incomplete chapter list/);
});

test("freewebnovel: reads only the chapter text", async (t) => {
  mockSite(t, { [`${BOOK}/chapter-1`]: `<div>Site menu</div><div id="article">${prose("Story")}<ins>Buy now</ins><script>track()</script></div>` });
  const text = textOf(await bodyFreeWebNovel(`${BOOK}/chapter-1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|Buy now|track/);
});
