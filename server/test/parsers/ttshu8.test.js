import test from "node:test";
import assert from "node:assert/strict";
import { tocTtshu8 } from "../../src/parsers/ttshu8.js";
import { mockSite } from "./_harness.js";

const SITE = "https://m.ttshu8.com";
const link = (n, book = 12) => `<a href="/book/${book}/${n}.html">Chapter ${n}</a>`;

test("ttshu8: walks the range pages until one adds nothing new", async (t) => {
  const requests = mockSite(t, {
    [`${SITE}/book/12/`]: `${link(1)}${link(2)}${link(9, 77)}<a href="/top.html">Top</a>`,
    [`${SITE}/book/12_2/`]: `${link(2)}${link(3)}`,
    [`${SITE}/book/12_3/`]: link(3),
  });
  assert.deepEqual(await tocTtshu8(`${SITE}/book/12/`), [1, 2, 3].map((n) => ({ url: `${SITE}/book/12/${n}.html`, title: `Chapter ${n}` })));
  assert.equal(requests.length, 3);
});

test("ttshu8: an address without a book returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocTtshu8(`${SITE}/sort/1/`), []);
  assert.equal(requests.length, 0);
});
