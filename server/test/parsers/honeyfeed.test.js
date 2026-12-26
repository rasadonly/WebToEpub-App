import test from "node:test";
import assert from "node:assert/strict";
import { tocHoneyfeed } from "../../src/parsers/honeyfeed.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.honeyfeed.fm";

test("honeyfeed: lists chapters oldest first, including percent-encoded links", async (t) => {
  mockSite(t, {
    [`${SITE}/novels/5/chapters`]: `<a href="/chapters/30">  Third
      part </a><a href="/chapters/9">First part</a><a href="https://proxy.example/?url=${encodeURIComponent(`${SITE}/chapters/12`)}"></a>
      <a href="/chapters/9">Again</a><a href="/novels/6">Other book</a><a href="/u/77">Author</a>`,
  });
  assert.deepEqual(await tocHoneyfeed(`${SITE}/novels/5`), [
    { url: `${SITE}/chapters/9`, title: "First part" }, { url: `${SITE}/chapters/12`, title: "Chapter 2" }, { url: `${SITE}/chapters/30`, title: "Third part" },
  ]);
});

test("honeyfeed: an address without a book number is an error", async (t) => {
  mockSite(t, {});
  await assert.rejects(tocHoneyfeed(`${SITE}/ranking`), /No Honeyfeed novel id/);
});
