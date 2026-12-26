import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelRoll, tocNovelRoll } from "../../src/parsers/novelroll.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://novelroll.com/book/demo";

test("novelroll: reads every list page and skips unreleased and foreign chapters", async (t) => {
  mockSite(t, {
    [`${BOOK}?toc`]: `<a href="/book/demo/chapter-2-two">Two</a><a href="/book/demo/chapter-1-one">One</a>
      <a href="/book/other/chapter-1-one">Other book</a><a href="/book/demo?toc&amp;page=2">2</a><a href="/book/demo?toc&amp;page=3">3</a>`,
    [`${BOOK}?toc&page=2`]: `<a href="/book/demo/chapter-3"></a>`,
    [`${BOOK}?toc&page=3`]: `<a href="/book/demo/chapter-4-four">Four</a>
      <a href="/book/demo/chapter-5">When will Chapter 5 come out ?</a><a class="text-secondary" href="/book/demo/chapter-6">Chapter 6</a>`,
  });
  const items = await tocNovelRoll(BOOK);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/chapter-1-one`, "One"],
    [`${BOOK}/chapter-2-two`, "Two"],
    [`${BOOK}/chapter-3`, "Chapter 3"],
    [`${BOOK}/chapter-4-four`, "Four"],
  ]);
});

test("novelroll: a list page that never loads is an error, not a shorter book", async (t) => {
  mockSite(t, { [`${BOOK}?toc`]: `<a href="/book/demo/chapter-1-one">One</a><a href="?toc&amp;page=2">2</a>` });
  await assert.rejects(tocNovelRoll(BOOK), /Incomplete chapter list/);
});

test("novelroll: reads the article only, and rejects an empty one", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapter-1-one`]: `<nav>Site menu</nav><article class="prose">${prose("Story")}<script>track()</script></article>`,
    [`${BOOK}/chapter-2-two`]: `<nav>Site menu</nav><article class="prose"></article>`,
  });
  const text = textOf(await bodyNovelRoll(`${BOOK}/chapter-1-one`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|track/);
  await assert.rejects(bodyNovelRoll(`${BOOK}/chapter-2-two`), /no readable content/);
});
