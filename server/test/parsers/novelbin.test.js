import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelBinMirror } from "../../src/parsers/novelbin.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://novel-bin.com/novel-bin/demo";

test("novelbin: fills in the chapters the book page does not show", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel-bin/demo/reviews">Reviews</a><a href="/novel-bin/demo/chapter-1">Chapter 1: Start</a><a href="/novel-bin/demo/chapter-3">Chapter 3: Latest</a>` });
  const items = await tocNovelBinMirror(BOOK);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/chapter-1`, "Chapter 1: Start"],
    [`${BOOK}/chapter-2`, "Chapter 2"],
    [`${BOOK}/chapter-3`, "Chapter 3: Latest"],
  ]);
});

test("novelbin: trusts the printed total when it is higher than the links", async (t) => {
  mockSite(t, { [BOOK]: `<p>Showing the first 30 chapters (<b>1,002</b> total)</p><a href="/novel-bin/demo/chapter-1">Chapter 1</a>` });
  const items = await tocNovelBinMirror(BOOK);
  assert.equal(items.length, 1002);
  assert.deepEqual(items.at(-1), { url: `${BOOK}/chapter-1002`, title: "Chapter 1002" });
});

test("novelbin: a page with no chapters gives an empty list", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel-bin/demo/reviews">Reviews</a>` });
  assert.deepEqual(await tocNovelBinMirror(BOOK), []);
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
