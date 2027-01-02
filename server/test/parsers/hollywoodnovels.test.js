import test from "node:test";
import assert from "node:assert/strict";
import { bodyHollywoodNovels, hollywoodLabel, hollywoodNovelsMeta, tocHollywoodNovels } from "../../src/parsers/hollywoodnovels.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://hollywoodnovels.blogspot.com";
const LABEL = "Demo Fox Tale";
const CHAPTER1 = `${SITE}/2026/01/chapter-1-demo.html`;
const feedUrl = (from) =>
  `${SITE}/feeds/posts/summary/-/${encodeURIComponent(LABEL)}?alt=json&orderby=published&max-results=150&start-index=${from}`;
const entry = (title, path, date) => ({
  title: { $t: title },
  link: [{ rel: "alternate", href: `${SITE}${path}` }],
  published: { $t: date },
});
// Feed answers newest first, in short pages.
const FEED1 = {
  feed: {
    openSearch$totalResults: { $t: "3" },
    entry: [
      entry("Chapter 3: End", "/2026/01/chapter-3-demo.html", "2026-01-03T10:00:00Z"),
      entry("Chapter 2: Middle", "/2026/01/chapter-2-demo.html", "2026-01-02T10:00:00Z"),
    ],
  },
};
const FEED2 = {
  feed: {
    openSearch$totalResults: { $t: "3" },
    entry: [entry("Chapter 1: Start", "/2026/01/chapter-1-demo.html", "2026-01-01T10:00:00Z")],
  },
};
const chapterPage = `<span class="byline post-labels"><a href="${SITE}/search/label/${encodeURIComponent(LABEL)}" rel="tag">${LABEL}</a></span>` +
  `<div class="widget"><a href="${SITE}/search/label/Other%20Book">9. Other Book</a></div>`;

test("hollywoodnovels: a chapter post lists its whole label, oldest first", async (t) => {
  mockSite(t, { [CHAPTER1]: chapterPage, [feedUrl(1)]: FEED1, [feedUrl(3)]: FEED2 });
  assert.deepEqual(await tocHollywoodNovels(CHAPTER1), [
    { url: CHAPTER1, title: "Chapter 1: Start" },
    { url: `${SITE}/2026/01/chapter-2-demo.html`, title: "Chapter 2: Middle" },
    { url: `${SITE}/2026/01/chapter-3-demo.html`, title: "Chapter 3: End" },
  ]);
});

test("hollywoodnovels: the sidebar label is not the book label", () => {
  assert.equal(hollywoodLabel(chapterPage, CHAPTER1), LABEL);
  assert.equal(hollywoodLabel("", `${SITE}/search/label/${encodeURIComponent(LABEL)}`), LABEL);
});

test("hollywoodnovels: a label address (the search route) lists the same chapters", async (t) => {
  mockSite(t, { [feedUrl(1)]: FEED1, [feedUrl(3)]: FEED2 });
  const items = await tocHollywoodNovels(`${SITE}/search/label/${encodeURIComponent(LABEL)}`);
  assert.deepEqual(items.map((i) => i.title), ["Chapter 1: Start", "Chapter 2: Middle", "Chapter 3: End"]);
});

test("hollywoodnovels: a contents page reads the feed, not its stale list", async (t) => {
  const page = `${SITE}/p/demo-fox-tale.html`;
  mockSite(t, {
    [page]: `<div class="post-body"><p>Table of contents:</p><a href="${CHAPTER1}">Chapter 1 &gt;&gt;</a></div>`,
    [CHAPTER1]: chapterPage,
    [feedUrl(1)]: FEED1,
    [feedUrl(3)]: FEED2,
  });
  assert.equal((await tocHollywoodNovels(page)).length, 3);
});

test("hollywoodnovels: an address naming no book fails honestly, not as a sidebar book", async (t) => {
  mockSite(t, { [`${SITE}/`]: `<div class="widget"><a href="${SITE}/search/label/Other%20Book">9. Other Book</a></div>` });
  await assert.rejects(tocHollywoodNovels(`${SITE}/`), (e) => e.restricted === true && /does not name a book/.test(e.message));
});

test("hollywoodnovels: a feed page that cannot load is incomplete, never a short book", async (t) => {
  mockSite(t, { [feedUrl(1)]: FEED1 });
  await assert.rejects(
    tocHollywoodNovels(`${SITE}/search/label/${encodeURIComponent(LABEL)}`),
    /^Error: Incomplete chapter list/
  );
});

test("hollywoodnovels: chapter prose drops the next-chapter and Patreon tail", async (t) => {
  mockSite(t, {
    [CHAPTER1]: `<div class="post-body entry-content">${prose("Story")}` +
      `<h3><a href="${SITE}/2026/01/chapter-2-demo.html">Next Chapter</a></h3>` +
      `<div>As a cherished member of our <a href="https://www.patreon.com/example">Patreon</a> community, early chapters await.</div></div>`,
  });
  const text = textOf(await bodyHollywoodNovels(CHAPTER1));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Next Chapter|Patreon|early chapters/);
});

test("hollywoodnovels: meta title is the book label, not the chapter title", async (t) => {
  mockSite(t, { [CHAPTER1]: `<meta property="og:image" content="https://example.com/cover.jpg">${chapterPage}` });
  assert.deepEqual(await hollywoodNovelsMeta(CHAPTER1), {
    title: LABEL, author: "", cover: "https://example.com/cover.jpg", description: "",
  });
  assert.equal((await hollywoodNovelsMeta(`${SITE}/search/label/${encodeURIComponent(LABEL)}`)).title, LABEL);
});
