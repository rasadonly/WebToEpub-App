import test from "node:test";
import assert from "node:assert/strict";
import { tocTwkan } from "../../src/parsers/twkan.js";
import { mockSite } from "./_harness.js";

const SITE = "https://twkan.com";

test("twkan: reads the complete list the page loads on demand", async (t) => {
  mockSite(t, {
    [`${SITE}/ajax_novels/chapterlist/12.html`]: `<li><a href="${SITE}/txt/12/501">第1章 <b>Arrival</b></a></li><li><a href="/txt/12/502">第2章</a></li><li><a href="/txt/77/1">Other book</a></li><li><a href="/book/12.html">Book</a></li>`,
  });
  assert.deepEqual(await tocTwkan(`${SITE}/book/12/index.html`), [
    { url: `${SITE}/txt/12/501`, title: "第1章 Arrival" },
    { url: `${SITE}/txt/12/502`, title: "第2章" },
  ]);
});

test("twkan: an address without a book returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocTwkan(`${SITE}/rank/`), []);
  assert.equal(requests.length, 0);
});
