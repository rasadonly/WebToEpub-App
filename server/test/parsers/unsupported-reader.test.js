import test from "node:test";
import assert from "node:assert/strict";
import { assertConvertible, fetchChapterLinks, fetchChapterContent } from "../../src/fetcher.js";

// 1 Jan 2027 last-6h sweep: flipbook / ebook-reader links churned to
// "All chapters failed to download". They carry no chapter text, so
// every entry point must fail fast with the real reason.
const READER_URLS = [
  "https://online.fliphtml5.com/cvgwr/lbvq/",
  "https://online.anyflip.com/abc/def/",
  "https://nubereader-epub.odilotk.es/#/34e4cbaa/7f728d21",
];

test("reader-only hosts are refused with an honest error", () => {
  for (const url of READER_URLS) {
    assert.throws(() => assertConvertible(url), /flipbook \/ ebook-reader page/);
  }
});

test("toc and chapter entry points refuse reader-only hosts before fetching", async () => {
  for (const url of READER_URLS) {
    await assert.rejects(fetchChapterLinks(url), /no chapter text to convert/);
    await assert.rejects(fetchChapterContent(url), /no chapter text to convert/);
  }
});

test("ordinary novel hosts and premium handling are unchanged", () => {
  assert.doesNotThrow(() => assertConvertible("https://novelib.com/book/demo"));
  assert.throws(() => assertConvertible("https://www.webnovel.com/book/1"), /premium site/);
});
