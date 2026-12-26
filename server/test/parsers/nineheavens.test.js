import test from "node:test";
import assert from "node:assert/strict";
import { tocNineHeavens } from "../../src/parsers/nineheavens.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://nineheavens.org/novels/demo";
const list = (...ns) => `<a href="/novels/demo/reviews">Reviews</a>${ns.map((n) => `<a href="/novels/demo/chapter-${n}-part">Chapter ${n}</a>`).join("")}`;

test("nineheavens: joins the newest-first pages in reading order", async (t) => {
  mockSite(t, {
    [`${BOOK}/?tab=chapters&page=1`]: list(10, 9),
    [`${BOOK}/?tab=chapters&page=2`]: list(2, 1),
    [`${BOOK}/?tab=chapters&page=3`]: list(),
  });
  const items = await tocNineHeavens(BOOK);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [1, 2, 9, 10].map((n) => [`${BOOK}/chapter-${n}-part`, `Chapter ${n}`]));
});

test("nineheavens: a list page that cannot be loaded fails instead of shortening the book", async (t) => {
  mockSite(t, { [`${BOOK}/?tab=chapters&page=1`]: list(2, 1) });
  await assert.rejects(tocNineHeavens(BOOK), /Incomplete chapter list/);
});
