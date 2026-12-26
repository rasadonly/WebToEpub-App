import test from "node:test";
import assert from "node:assert/strict";
import { bodyShanghaiFantasy, tocShanghaiFantasy } from "../../src/parsers/shanghaifantasy.js";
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
