import test from "node:test";
import assert from "node:assert/strict";
import { tocScifiStories } from "../../src/parsers/scifistories.js";
import { mockSite } from "./_harness.js";

const SITE = "https://scifistories.com";

test("scifistories: opens the reader index and lists this story's chapters in order", async (t) => {
  mockSite(t, {
    [`${SITE}/library/storyInfo.php?id=8`]: `<a href="/a/author">Author</a><a href="/s/8/demo-story">Read</a>`,
    [`${SITE}/s/8/demo-story`]: `<a href="/s/8/demo-story/10">Chapter 10</a><a href="/s/8/demo-story/2">Chapter 2</a><a href="/s/8/demo-story/1">Chapter 1</a><a href="/s/9/other/1">Other</a><a href="/s/8/demo-story/1/vote">Vote</a>`,
  });
  const items = await tocScifiStories(`${SITE}/library/storyInfo.php?id=8`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [1, 2, 10].map((n) => [`${SITE}/s/8/demo-story/${n}`, `Chapter ${n}`]));
});

test("scifistories: a page without a reader link gives no chapters", async (t) => {
  mockSite(t, { [`${SITE}/news`]: `<a href="/a/author">Author</a>` });
  assert.deepEqual(await tocScifiStories(`${SITE}/news`), []);
});
