import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelNice, tocNovelNice } from "../../src/parsers/novelnice.js";
import { mockSite, textOf } from "./_harness.js";

const BOOK = "https://novelnice.com/read/demo";
const row = (n, title) => `<a href="/read/demo/chapter-${n}"><p>${n}</p><p>${title}</p></a>`;

test("novelnice: walks the list pages, cleans titles and ignores other books", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters?page=1`]: row(2, "2 Chapter 2 Rain") + row(1, "Chapter 1: Sun") + `<a href="/read/other/chapter-9"><p>9</p><p>Decoy</p></a>`,
    [`${BOOK}/chapters?page=2`]: `<a href="/api/proxy?url=${encodeURIComponent(`${BOOK}/chapter-3`)}">Open</a>`,
    [`${BOOK}/chapters?page=3`]: `<p>No chapters</p>`,
  });
  assert.deepEqual(await tocNovelNice(BOOK), [
    { url: `${BOOK}/chapter-1`, title: "Chapter 1: Sun" },
    { url: `${BOOK}/chapter-2`, title: "Chapter 2: Rain" },
    { url: `${BOOK}/chapter-3`, title: "Chapter 3" },
  ]);
});

test("novelnice: reads every stated list page, not just until a short one", async (t) => {
  const requests = mockSite(t, {
    [`${BOOK}/chapters?page=1`]: row(1, "Chapter 1: Sun") + `<span>Page 1 / 3</span>`,
    [`${BOOK}/chapters?page=2`]: row(2, "Chapter 2: Rain"),
    [`${BOOK}/chapters?page=3`]: row(3, "Chapter 3: Snow"),
  });
  assert.deepEqual((await tocNovelNice(BOOK)).map((c) => c.title), [
    "Chapter 1: Sun",
    "Chapter 2: Rain",
    "Chapter 3: Snow",
  ]);
  // Exactly the stated pages: no speculative page 4 probe.
  assert.equal(requests.filter((r) => r.url.includes("/chapters?")).length, 3);
});

test("novelnice: an empty stated list page is incomplete, never a short list", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters?page=1`]: row(1, "Chapter 1: Sun") + `<span>Page 1 / 2</span>`,
    [`${BOOK}/chapters?page=2`]: `<p>Just a moment...</p>`,
  });
  await assert.rejects(() => tocNovelNice(BOOK), (e) => /^Incomplete /.test(e.message));
});

test("novelnice: removes the doubled heading and the page around the text", async (t) => {
  mockSite(t, { [`${BOOK}/chapter-1`]: `<nav>Menu</nav><div class="chapter-prose"><p>1: Chapter 1: Sun 1: Chapter 1: Sun When morning came.</p><p>Next line.</p></div><footer>Comments</footer>` });
  assert.equal(textOf(await bodyNovelNice(`${BOOK}/chapter-1`)), "When morning came. Next line.");
});

test("novelnice: uses the article when the usual text block is missing", async (t) => {
  mockSite(t, { [`${BOOK}/chapter-2`]: `<nav>Menu</nav><article><p>Older layout.</p><script>track()</script></article>` });
  assert.equal(textOf(await bodyNovelNice(`${BOOK}/chapter-2`)), "Older layout.");
});
