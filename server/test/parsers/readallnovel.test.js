import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadAllNovel, tocReadAllNovel } from "../../src/parsers/readallnovel.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://readallnovel.online/novel/demo-book";

test("readallnovel: lists this book's chapters once each, in number order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/novel/demo-book/chapter/10">Ten</a><a href="/novel/demo-book/chapter/2">Two</a><a href="/novel/demo-book/chapter/1"></a>
      <a href="/novel/demo-book/chapter/2">Continue</a><a href="/novel/other-book/chapter/3">Other book</a>`,
  });
  const items = await tocReadAllNovel(`${BOOK}/chapter/2`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/chapter/1`, "Chapter 1"], [`${BOOK}/chapter/2`, "Two"], [`${BOOK}/chapter/10`, "Ten"],
  ]);
});

test("readallnovel: reads only the chapter text", async (t) => {
  mockSite(t, { [`${BOOK}/chapter/1`]: `<nav>Site menu</nav><div class="reader-content">${prose("Story")}<script>track()</script></div>` });
  const text = textOf(await bodyReadAllNovel(`${BOOK}/chapter/1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|track/);
});

test("readallnovel: an empty chapter is an error", async (t) => {
  mockSite(t, { [`${BOOK}/chapter/1`]: `<div class="reader-content">Soon</div>` });
  await assert.rejects(bodyReadAllNovel(`${BOOK}/chapter/1`), /no readable content/);
});
