import test from "node:test";
import assert from "node:assert/strict";
import { bodyShanghaiFantasy, filterShanghaiLockedLinks, tocShanghaiFantasy } from "../../src/parsers/shanghaifantasy.js";
import { heuristicTocLinks } from "../../src/fetch/generic.js";
import { parseHtml } from "../../src/fetch/html.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://shanghaifantasy.com";
const api = (page) => `${SITE}/wp-json/fiction/v1/chapters?category=42&order=asc&page=${page}&per_page=100`;
const row = (n, locked = false) => ({ permalink: `${SITE}/demo-${n}/`, title: ` Chapter ${n} `, locked });

test("shanghaifantasy: walks the API pages and leaves out locked chapters", async (t) => {
  mockSite(t, {
    [`${SITE}/novel/demo/`]: `<a href="/novel/other/">Other</a><ul data-cat="42"></ul>`,
    [api(1)]: Array.from({ length: 100 }, (_, i) => row(i + 1, i === 1)),
    [api(2)]: [row(101), row(102, true)],
  });
  const expected = [1, ...Array.from({ length: 99 }, (_, i) => i + 3)].map((n) => ({ url: `${SITE}/demo-${n}/`, title: `Chapter ${n}` }));
  assert.deepEqual(await tocShanghaiFantasy(`${SITE}/novel/demo/`), expected);
});

test("shanghaifantasy: a chapter address leads to its novel's list", async (t) => {
  mockSite(t, {
    [`${SITE}/demo-1/`]: `<a href="${SITE}/novel/demo/">Contents</a>`,
    [`${SITE}/novel/demo/`]: `<ul data-cat="42"></ul>`,
    [api(1)]: [row(1)],
    [`${SITE}/about/`]: "<p>About</p>",
  });
  assert.deepEqual(await tocShanghaiFantasy(`${SITE}/demo-1/`), [{ url: `${SITE}/demo-1/`, title: "Chapter 1" }]);
  await assert.rejects(tocShanghaiFantasy(`${SITE}/about/`), /chapter list id not found/);
});

test("shanghaifantasy: keeps the prose and drops buttons, ads and hidden text", async (t) => {
  mockSite(t, {
    [`${SITE}/demo-1/`]: `<nav>Site menu</nav><div class="contenta"><div class="patreon1">Support us</div>${prose("Story")}
      <p class="hideme">Stolen copy notice</p><div class="code-block">Advert</div><button>Next</button></div><div id="comments">Nice!</div>`,
  });
  assert.equal(textOf(await bodyShanghaiFantasy(`${SITE}/demo-1/`)), textOf(prose("Story")));
});

// The Firecrawl TOC fallback sweeps anchors from rendered HTML, where
// the API's `locked` boolean does not exist. Rows the HTML marks
// locked/premium must not enter the list; a free chapter whose title
// merely contains "Locked" must stay.
test("shanghaifantasy: swept TOC drops HTML-marked locked/premium rows", () => {
  const page = `${SITE}/novel/demo/`;
  const doc = parseHtml(`<ul>
    <li><a href="/demo-chapter-1/">Chapter 1</a></li>
    <li class="chapter locked"><a href="/demo-chapter-2/">Chapter 2</a></li>
    <li><a href="/demo-chapter-3/" data-locked="true">Chapter 3</a></li>
    <li><a href="/demo-chapter-4/">Chapter 4</a><span class="badge">Premium</span></li>
    <li><a href="/demo-chapter-5/">Chapter 5 🔒</a></li>
    <li><a href="/demo-chapter-6/">Chapter 6: The Locked Door</a></li>
    <li><a href="/demo-chapter-7/">Chapter 7</a></li>
  </ul>`);
  const swept = heuristicTocLinks(doc, page);
  assert.equal(swept.length, 7); // the sweep alone would list them all
  const out = filterShanghaiLockedLinks(doc, swept, page);
  assert.deepEqual(out.map((c) => c.url), [1, 6, 7].map((n) => `${SITE}/demo-chapter-${n}/`));
});
