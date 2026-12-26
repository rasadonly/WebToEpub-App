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
  mockSite(t, { [`${BOOK}/?tab=chapters&page=1`]: list(2, 1), [`${BOOK}/?tab=chapters&page=2`]: new Response("error", { status: 500 }) });
  await assert.rejects(tocNineHeavens(BOOK), /Incomplete chapter list/);
});

test("nineheavens: reads untitled addresses, skips other novels and ends at the 404 page", async (t) => {
  mockSite(t, { [`${BOOK}/?tab=chapters&page=1`]: `<a href="/novels/demo/chapter-2/">Chapter 2</a><a href="/novels/demo/chapter-1/">Chapter 1</a><a href="/novels/other/chapter-3-b/">Other 3</a><a href="/novels/other/chapter-4/">Other 4</a>` });
  const items = await tocNineHeavens(BOOK);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [1, 2].map((n) => [`${BOOK}/chapter-${n}/`, `Chapter ${n}`]));
});

test("nineheavens: titles leave out the date and reading time, and beat the read button", async (t) => {
  const entry = (n, name) => `<a href="/novels/demo/chapter-${n}-part/" class="ct"><span class="ct-n">${n}</span><span class="ct-t"><b>${name}</b><small><time>1 Jan</time> · 13 min read</small></span></a>`;
  mockSite(t, { [`${BOOK}/?tab=chapters&page=1`]: `<a class="button sx-read" href="/novels/demo/chapter-1-part/">Read chapter 1</a>${entry(3, "Chapter 3 - Tea")}${entry(2, "")}${entry(1, "Salt &amp; Stone")}` });
  assert.deepEqual((await tocNineHeavens(BOOK)).map((i) => i.title), ["Chapter 1: Salt & Stone", "Chapter 2", "Chapter 3 - Tea"]);
});
