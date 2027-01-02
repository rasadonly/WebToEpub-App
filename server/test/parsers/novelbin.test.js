import test from "node:test";
import assert from "node:assert/strict";
import { novelBinMeta, tocNovelBinMirror } from "../../src/parsers/novelbin.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://novel-bin.com/novel-bin/demo";
const ARCHIVE = "https://novelping.com/ajax/chapter-archive?novelId=demo";
const pingLink = (n) =>
  `<li><a href="https://novelping.com/book/demo/chapter-${n}-part-${n}" title="Chapter ${n}: Part ${n}">Chapter ${n}</a></li>`;

test("novelbin: fills in the chapters the book page does not show", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel-bin/demo/reviews">Reviews</a><a href="/novel-bin/demo/chapter-1">Chapter 1: Start</a><a href="/novel-bin/demo/chapter-3">Chapter 3: Latest</a>` });
  const batches = [];
  const items = await tocNovelBinMirror(BOOK, { emit: (b) => batches.push(b.length) });
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/chapter-1`, "Chapter 1: Start"],
    [`${BOOK}/chapter-2`, "Chapter 2"],
    [`${BOOK}/chapter-3`, "Chapter 3: Latest"],
  ]);
  assert.deepEqual(batches, [3]); // emitted early
});

test("novelbin: trusts the printed total when it is higher than the links", async (t) => {
  mockSite(t, { [BOOK]: `<p>Showing the first 30 chapters (<b>1,002</b> total)</p><a href="/novel-bin/demo/chapter-1">Chapter 1</a>` });
  const items = await tocNovelBinMirror(BOOK);
  assert.equal(items.length, 1002);
  assert.deepEqual(items.at(-1), { url: `${BOOK}/chapter-1002`, title: "Chapter 1002" });
});

test("novelbin: another novel's chapters neither join nor lengthen this one", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel-bin/other/chapter-9">Other 9</a><a href="/novel-bin/demo/chapter-1">Chapter 1</a><a href="/novel-bin/demo/chapter-3">Chapter 3</a><a href="/novel-bin/other/chapter-3">Other 3</a>` });
  const items = await tocNovelBinMirror(BOOK);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [1, 2, 3].map((n) => [`${BOOK}/chapter-${n}`, `Chapter ${n}`]));
});

test("novelbin: keeps chapters whose addresses do not name the book", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/read/77/chapter-1">Chapter 1</a>` });
  assert.deepEqual((await tocNovelBinMirror(BOOK)).map((i) => i.url), ["https://novel-bin.com/read/77/chapter-1"]);
});

test("novelbin: premium-badged rows are excluded", async (t) => {
  mockSite(t, { [BOOK]:
    `<li><a href="/novel-bin/demo/chapter-1">Chapter 1</a></li>` +
    `<li><a href="/novel-bin/demo/chapter-2">Chapter 2</a><span class="chapter-tier-badge--premium">Premium</span></li>` +
    `<li><a href="/novel-bin/demo/chapter-3">Chapter 3</a></li>` });
  // Chapter 2 is premium: the sequential fill must not resurrect it as a
  // guessed free chapter, so only the listed free chapters come back.
  const items = await tocNovelBinMirror(BOOK);
  assert.deepEqual(items.map((i) => i.title), ["Chapter 1", "Chapter 3"]);
});

test("novelbin: parked Redirecting shell falls back to the NovelPing slug", async (t) => {
  mockSite(t, {
    [BOOK]: `<html><head><title>Redirecting...</title></head><body><script>fetch("https://router.parklogic.com/novel-bin/demo/")</script></body></html>`,
    [ARCHIVE]: `<ul>${pingLink(2)}${pingLink(1)}</ul>`,
  });
  const batches = [];
  const items = await tocNovelBinMirror("https://novel-bin.net/novel-bin/demo/", { emit: (b) => batches.push(b.map((i) => i.title)) });
  assert.deepEqual(items, [
    { url: "https://novelping.com/book/demo/chapter-1-part-1", title: "Chapter 1: Part 1" },
    { url: "https://novelping.com/book/demo/chapter-2-part-2", title: "Chapter 2: Part 2" },
  ]);
  assert.deepEqual(batches, [["Chapter 1: Part 1", "Chapter 2: Part 2"]]);
});

test("novelbin: parked shell with no successor copy fails honestly, not zero chapters", async (t) => {
  mockSite(t, {
    [BOOK]: `<html><head><title>Redirecting...</title></head><body>parklogic</body></html>`,
    [ARCHIVE]: `<div class="panel">No chapters</div>`,
  });
  await assert.rejects(tocNovelBinMirror(BOOK), (e) => e.restricted && /no longer serves books/.test(e.message));
});

test("novelbin: meta never returns the parked Redirecting title", async (t) => {
  mockSite(t, {
    [BOOK]: `<html><head><title>Redirecting...</title></head><body>parklogic</body></html>`,
    "https://novelping.com/book/demo":
      `<meta property="og:title" content="Demo Book | NovelPing">` +
      `<meta property="og:novel:author" content="An Author">` +
      `<meta property="og:image" content="https://images.novelping.com/novel/demo.jpg">` +
      `<meta name="description" content="A demo.">`,
  });
  assert.deepEqual(await novelBinMeta(BOOK), {
    title: "Demo Book", author: "An Author",
    cover: "https://images.novelping.com/novel/demo.jpg", description: "A demo.",
  });
});
