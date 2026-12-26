import test from "node:test";
import assert from "node:assert/strict";
import { tocWtNovels } from "../../src/parsers/wtnovels.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://wtnovels.com/novels/demo";

test("wtnovels: reads the full list page and sorts it by chapter number", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters/`]: `<a href="/novels/demo/a-chapter-10-end/">Ten</a><a href="/novels/demo/b-chapter-2-road/">Two</a>
      <a href="/novels/demo/c-chapter-1-start/">One</a><a href="/novels/demo/c-chapter-1-start/">Read first</a>
      <a href="/novels/other/d-chapter-3-x/">Other</a><a href="/novels/demo/reviews/">Reviews</a>`,
  });
  assert.deepEqual(await tocWtNovels(`${BOOK}/`), [
    { url: `${BOOK}/c-chapter-1-start/`, title: "One" },
    { url: `${BOOK}/b-chapter-2-road/`, title: "Two" },
    { url: `${BOOK}/a-chapter-10-end/`, title: "Ten" },
  ]);
});

test("wtnovels: an address without a novel returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocWtNovels("https://wtnovels.com/genres/"), []);
  assert.equal(requests.length, 0);
});

test("wtnovels: keeps chapters whose address has a number but no title", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters/`]: `<a href="/novels/demo/a-chapter-3-end">Three</a><a href="/novels/demo/a-chapter-2">Two</a><a href="/novels/demo/a-chapter-1/">One</a>`,
  });
  assert.deepEqual((await tocWtNovels(BOOK)).map((i) => i.title), ["One", "Two", "Three"]);
});
