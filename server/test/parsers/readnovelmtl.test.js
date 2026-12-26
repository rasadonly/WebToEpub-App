import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadNovelMtl, tocReadNovelMtl } from "../../src/parsers/readnovelmtl.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://readnovelmtl.com";
const expected = [{ url: `${SITE}/demo/1`, title: "Chapter 1" }, { url: `${SITE}/demo/2`, title: "Chapter 2" }];
const links = `<a href="/demo/1"> Chapter 1 </a><a href="/demo/2">Chapter 2</a><a href="/demo/1">Chapter 1</a>`;

test("readnovelmtl: reads the chapter menu only, once per chapter", async (t) => {
  mockSite(t, { [`${SITE}/demo`]: `<a href="/other">Other</a><section><h2 id="chapters">Chapters</h2>${links}</section>` });
  assert.deepEqual(await tocReadNovelMtl(`${SITE}/demo`), expected);
});

test("readnovelmtl: falls back to a plain chapter list", async (t) => {
  mockSite(t, { [`${SITE}/demo`]: `<a href="/other">Other</a><div class="chapter-list"><a href="#top">Top</a>${links}</div>` });
  assert.deepEqual(await tocReadNovelMtl(`${SITE}/demo`), expected);
});

test("readnovelmtl: returns the chapter without menu, scripts or ads", async (t) => {
  mockSite(t, { [`${SITE}/demo/1`]: `<nav>Menu</nav><div class="chapter-content">${prose("Harbour")}<script>track()</script><div class="ads">Buy now</div></div>` });
  assert.equal(textOf(await bodyReadNovelMtl(`${SITE}/demo/1`)), textOf(prose("Harbour")));
});
