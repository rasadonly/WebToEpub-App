import test from "node:test";
import assert from "node:assert/strict";
import { tocTimotxt } from "../../src/parsers/timotxt.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.timotxt.com";

test("timotxt: reads the full list page, once per chapter and in order", async (t) => {
  mockSite(t, {
    [`${SITE}/12/dir`]: `<a href="/12/30.html">Three</a><a href="/12/4.html">One</a><a href="/12/5.html">Two</a><a href="/12/30.html">Latest</a><a href="/77/1.html">Other book</a><a href="/12/about.html">About</a>`,
  });
  assert.deepEqual(await tocTimotxt(`${SITE}/12/`), [
    { url: `${SITE}/12/4.html`, title: "One" },
    { url: `${SITE}/12/5.html`, title: "Two" },
    { url: `${SITE}/12/30.html`, title: "Three" },
  ]);
});

test("timotxt: the home page returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocTimotxt(`${SITE}/`), []);
  assert.equal(requests.length, 0);
});
