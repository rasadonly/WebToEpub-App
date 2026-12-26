import test from "node:test";
import assert from "node:assert/strict";
import { tocRanobes } from "../../src/parsers/ranobes.js";
import { mockSite } from "./_harness.js";

const SITE = "https://ranobes.top";
const INDEX = `${SITE}/chapters/demo/`;
const row = (n) => `<div class="cat_line"><a href="/demo/${n}.html" title="Chapter ${n}">Chapter ${n}</a></div>`;
const chapters = (...ns) => ns.map((n) => ({ url: `${SITE}/demo/${n}.html`, title: `Chapter ${n}` }));

test("ranobes: joins all index pages, oldest chapter first", async (t) => {
  mockSite(t, {
    [INDEX]: `<a href="/news.html" title="News">News</a><div id="dle-content">${row(5)}${row(4)}</div><script>window.data={"pages_count":3}</script>`,
    [`${INDEX}page/2/`]: `<div id="dle-content">${row(4)}${row(3)}${row(2)}</div>`,
    [`${INDEX}page/3/`]: `<div id="dle-content">${row(1)}</div>`,
  });
  assert.deepEqual(await tocRanobes(`${SITE}/ranobe/77-demo.html`), chapters(1, 2, 3, 4, 5));
});

test("ranobes: follows the index link of other book pages", async (t) => {
  mockSite(t, {
    [`${SITE}/book/demo`]: `<a href="/news.html">News</a><div class="r-fullstory-chapters-foot"><a href="/chapters/demo">All chapters</a></div>`,
    [INDEX]: `<div id="dle-content">${row(2)}${row(1)}</div>`,
  });
  assert.deepEqual(await tocRanobes(`${SITE}/book/demo`), chapters(1, 2));
});

test("ranobes: reads the short list when the page has no index link", async (t) => {
  mockSite(t, {
    [`${SITE}/book/demo`]: `<a href="/news.html">News</a><ul class="chapters-scroll-list"><li><a href="/demo/2.html"><b class="title">Two</b> 1 day ago</a></li><li><a href="/demo/1.html"><b class="title">One</b> 2 days ago</a></li></ul>`,
  });
  assert.deepEqual(await tocRanobes(`${SITE}/book/demo`), [
    { url: `${SITE}/demo/1.html`, title: "One" },
    { url: `${SITE}/demo/2.html`, title: "Two" },
  ]);
});

test("ranobes: an empty page in the middle is an error, not a short book", async (t) => {
  mockSite(t, {
    [INDEX]: `<div id="dle-content">${row(3)}</div><script>window.data={"pages_count":3}</script>`,
    [`${INDEX}page/2/`]: `<div id="dle-content"></div>`,
  });
  await assert.rejects(tocRanobes(`${SITE}/ranobe/77-demo.html`), /page 2 of 3 came back empty/);
});

test("ranobes: an index address starts at its first page", async (t) => {
  mockSite(t, {
    [INDEX]: `<div id="dle-content">${row(3)}${row(2)}</div><div class="pages"><a href="/chapters/demo/page/2/">2</a></div>`,
    [`${INDEX}page/2/`]: `<div id="dle-content">${row(1)}</div>`,
  });
  assert.deepEqual(await tocRanobes(INDEX), chapters(1, 2, 3));
  assert.deepEqual(await tocRanobes(`${INDEX}page/2/`), chapters(1, 2, 3));
});
