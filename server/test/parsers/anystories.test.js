import test from "node:test";
import assert from "node:assert/strict";
import { bodyAnystories, tocAnystories } from "../../src/parsers/anystories.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://www.anystories.app/book/demo";

test("anystories: fills in the chapters the book page does not link", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/genres/drama">Drama</a><p>4Chapters</p><a href="/book/demo/chapters/1">One</a><a href="/book/demo/chapters/4">Four</a>` });
  assert.deepEqual(await tocAnystories(BOOK), [1, 2, 3, 4].map((n) => ({ url: `${BOOK}/chapters/${n}`, title: `Chapter ${n}` })));
});

test("anystories: lists the linked chapters when the total is missing", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/genres/drama">Drama</a><a href="/book/demo/chapters/1">One</a><a href="/book/demo/chapters/1">Read</a><a href="/book/demo/chapters/2">Two</a>` });
  assert.deepEqual(await tocAnystories(BOOK), [
    { url: `${BOOK}/chapters/1`, title: "One" },
    { url: `${BOOK}/chapters/2`, title: "Two" },
  ]);
});

test("anystories: drops the app promo and the chapter sidebar", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters/1`]: `<article><div class="nav">Next Chapter</div><div class="mb-4 overflow-hidden">${prose("Story")}<div>Continue Reading in App</div><script>track()</script></div><div>Chapters1. Chapter 1</div></article>`,
  });
  assert.match(textOf(await bodyAnystories(`${BOOK}/chapters/1`)), /^Story line 1 .*Story line 12 is an invented sentence used only for testing\.$/);
});

test("anystories: a page without an article is an error", async (t) => {
  mockSite(t, { [`${BOOK}/chapters/9`]: "<p>JavaScript is disabled</p>" });
  await assert.rejects(bodyAnystories(`${BOOK}/chapters/9`), /prose not found/);
});

test("anystories: reads a total with a thousands separator", async (t) => {
  mockSite(t, { [BOOK]: `<p>1,002 Chapters</p><a href="/book/demo/chapters/1">One</a>` });
  const items = await tocAnystories(BOOK);
  assert.equal(items.length, 1002);
  assert.equal(items.at(-1).url, `${BOOK}/chapters/1002`);
});
