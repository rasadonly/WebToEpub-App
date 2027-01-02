import test from "node:test";
import assert from "node:assert/strict";
import { fetchChapterLinks } from "../../src/fetcher.js";
import { tocWuxiasky } from "../../src/parsers/wuxiasky.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://www.wuxiasky.net/story/demo-book/";
const row = (id, title, cls = "_publish") =>
  `<li class="chapter-group__list-item ${cls}"><a href="https://www.wuxiasky.net/chapter/chapter-${id}/">${title}</a></li>`;
const PAGE = `<section class="story__chapters"><ol class="chapter-group__list">
  ${row(11, "Title")}
  ${row(12, "Info")}
  ${row(13, "Chapter 001 【Start】")}
  <li class="chapter-group__list-item _folding-toggle">Show more</li>
  ${row(14, "Chapter 002", "_publish _foldable")}
  ${row(15, "Chapter 003", "_password")}
  ${row(16, "Chapter 004", "_future")}
</ol></section>`;

test("wuxiasky: one fetch, emits the complete list in final order, main page first", async (t) => {
  const requests = mockSite(t, { [BOOK]: PAGE });
  const batches = [];
  const items = await tocWuxiasky(BOOK, { emit: (batch) => batches.push(batch) });
  assert.deepEqual(items, [
    { url: BOOK, title: "" },
    { url: "https://www.wuxiasky.net/chapter/chapter-11/", title: "Title" },
    { url: "https://www.wuxiasky.net/chapter/chapter-12/", title: "Info" },
    { url: "https://www.wuxiasky.net/chapter/chapter-13/", title: "Chapter 001 【Start】" },
    { url: "https://www.wuxiasky.net/chapter/chapter-14/", title: "Chapter 002" },
  ]);
  // Locked/future chapters stay out; the first batch is the whole list.
  assert.deepEqual(batches, [items]);
  assert.equal(requests.length, 1);
});

test("wuxiasky: through fetchChapterLinks the story page is fetched once, not probed twice", async (t) => {
  const requests = mockSite(t, { [BOOK]: PAGE });
  const batches = [];
  const items = await fetchChapterLinks(BOOK, "", {
    emit: (batch) => batches.push(batch.map((i) => i.title)),
  });
  assert.equal(items.length, 5);
  assert.deepEqual(batches[0], ["", "Title", "Info", "Chapter 001 【Start】", "Chapter 002"]);
  assert.deepEqual(requests.map((r) => r.url), [BOOK]);
});

test("wuxiasky: non-story pages and pages without the theme list fall back", async (t) => {
  mockSite(t, { [BOOK]: "<p>Nothing here</p>" });
  assert.deepEqual(await tocWuxiasky(BOOK), []);
  assert.deepEqual(await tocWuxiasky("https://www.wuxiasky.net/chapter/chapter-11/"), []);
  assert.deepEqual(await tocWuxiasky("https://example.com/story/demo-book/"), []);
});
