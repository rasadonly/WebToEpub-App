import test from "node:test";
import assert from "node:assert/strict";
import { tocAllNovelFull } from "../../src/parsers/allnovelfull.js";
import { mockSite } from "./_harness.js";

const SITE = "https://allnovelfull.com";

test("allnovelfull: lists the chapters once, without the latest-chapter box", async (t) => {
  mockSite(t, { [`${SITE}/demo.html`]: `<ul class="l-chapters"><li><a href="/demo/chapter-3.html">Latest</a></li></ul><div id="list-chapter"><ul class="list-chapter"><li><a href="/demo/chapter-1.html"><span>One</span></a></li><li><a href="/demo/chapter-2.html">Two</a></li></ul></div>` });
  assert.deepEqual(await tocAllNovelFull(`${SITE}/demo.html?page=2`), [
    { url: `${SITE}/demo/chapter-1.html`, title: "One" },
    { url: `${SITE}/demo/chapter-2.html`, title: "Two" },
  ]);
});

test("allnovelfull: a page without a chapter list returns no chapters", async (t) => {
  mockSite(t, { [`${SITE}/demo.html`]: `<a href="/other/chapter-1.html">Other book</a>` });
  assert.deepEqual(await tocAllNovelFull(`${SITE}/demo.html/`), []);
});
