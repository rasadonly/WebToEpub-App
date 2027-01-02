import test from "node:test";
import assert from "node:assert/strict";
import { bodyCharvi, tocCharvi } from "../../src/parsers/charvi.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://charvi-novel.blogspot.com";
const NOVEL = `${SITE}/2026/03/demo-tale.html`;
const LABEL = "Demo Tale of Testing";
const feedUrl = (from) =>
  `${SITE}/feeds/posts/summary/-/${encodeURIComponent(LABEL)}?alt=json&max-results=150&start-index=${from}`;
const entry = (title, path, labels, date) => ({
  title: { $t: title },
  link: [{ rel: "alternate", href: `${SITE}${path}` }],
  category: labels.map((term) => ({ term })),
  published: { $t: date },
});
const FEED = {
  feed: {
    openSearch$totalResults: { $t: "4" },
    entry: [
      entry("Chapter 2", "/2026/03/chapter-2.html", ["Chapter", LABEL], "2026-03-02T00:00:00Z"),
      entry(LABEL, "/2026/03/demo-tale.html", ["Series", "Project", LABEL], "2026-03-03T00:00:00Z"),
      entry("Chapter 1", "/2026/03/chapter-1.html", ["Chapter", LABEL], "2026-03-01T00:00:00Z"),
      entry("Chapter 10", "/2026/03/chapter-10.html", ["Chapter", LABEL], "2026-03-04T00:00:00Z"),
    ],
  },
};

test("charvi: a novel page lists its label's chapters, not itself", async (t) => {
  mockSite(t, {
    [NOVEL]: `<div id="clwd"><script>clwd.run('${LABEL}');</script></div>`,
    [feedUrl(1)]: FEED,
  });
  assert.deepEqual(await tocCharvi(NOVEL), [
    { url: `${SITE}/2026/03/chapter-1.html`, title: "Chapter 1" },
    { url: `${SITE}/2026/03/chapter-2.html`, title: "Chapter 2" },
    { url: `${SITE}/2026/03/chapter-10.html`, title: "Chapter 10" },
  ]);
});

test("charvi: a label address (the search route) lists the same chapters", async (t) => {
  mockSite(t, { [feedUrl(1)]: FEED });
  const items = await tocCharvi(`${SITE}/search/label/${encodeURIComponent(LABEL)}`);
  assert.deepEqual(items.map((i) => i.title), ["Chapter 1", "Chapter 2", "Chapter 10"]);
});

test("charvi: a chapter post finds its book from its longest label", async (t) => {
  const chapter = `${SITE}/2026/03/chapter-1.html`;
  mockSite(t, {
    [chapter]: `<a href="${SITE}/search/label/${encodeURIComponent(LABEL)}">book</a><a href="${SITE}/search/label/A">A</a>`,
    [feedUrl(1)]: FEED,
  });
  assert.equal((await tocCharvi(chapter)).length, 3);
});

test("charvi: chapter prose comes from .post-body", async (t) => {
  const chapter = `${SITE}/2026/03/chapter-1.html`;
  mockSite(t, { [chapter]: `<nav>Menu</nav><div class="post-body">${prose("Story")}</div>` });
  const text = textOf(await bodyCharvi(chapter));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Menu/);
});
