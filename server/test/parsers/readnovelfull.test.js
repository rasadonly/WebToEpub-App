import test from "node:test";
import assert from "node:assert/strict";
import { tocReadNovelFull } from "../../src/parsers/readnovelfull.js";
import { mockSite } from "./_harness.js";

const SITE = "https://readnovelfull.com";
const link = (n) => `<a href="/demo/chapter-${n}.html">Chapter ${n}</a>`;
const chapters = (...ns) => ns.map((n) => ({ url: `${SITE}/demo/chapter-${n}.html`, title: `Chapter ${n}` }));
const book = `<a href="/genre/drama">Drama</a><div data-novel-id="55"></div><ul class="list-chapter"><li>${link(1)}</li><li>${link(2)}</li></ul>`;

test("readnovelfull: uses the archive when it lists more chapters than the page", async (t) => {
  mockSite(t, {
    [`${SITE}/demo.html`]: book,
    [`${SITE}/ajax/chapter-archive?novelId=55`]: `<a href="/demo.html">Demo</a>${link(1)}${link(2)}${link(2)}${link(3)}`,
  });
  assert.deepEqual(await tocReadNovelFull(`${SITE}/demo.html`), chapters(1, 2, 3));
});

test("readnovelfull: keeps the page's list when the archive is missing", async (t) => {
  mockSite(t, { [`${SITE}/demo.html`]: book });
  assert.deepEqual(await tocReadNovelFull(`${SITE}/demo.html`), chapters(1, 2));
});
