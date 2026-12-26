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

test("ttshu8: a missing next page ends a book without a range list", async (t) => {
  mockSite(t, { [`${SITE}/book/12/`]: link(1) });
  assert.deepEqual((await tocTtshu8(`${SITE}/book/12/`)).map((i) => i.title), ["Chapter 1"]);
});

test("ttshu8: starts at the first range even from a later page's address", async (t) => {
  const requests = mockSite(t, {
    [`${SITE}/book/12/`]: `<option value="/book/12_1/">1</option><option value="/book/12_3/">3</option>${link(1)}`,
    [`${SITE}/book/12_2/`]: link(51),
    [`${SITE}/book/12_3/`]: link(101),
  });
  assert.deepEqual((await tocTtshu8(`${SITE}/book/12_2/`)).map((i) => i.title), ["Chapter 1", "Chapter 51", "Chapter 101"]);
  assert.equal(requests.length, 3); // nothing is requested past the last range
});

test("ttshu8: a listed range that cannot be loaded is an error", async (t) => {
  mockSite(t, { [`${SITE}/book/12/`]: `<option value="/book/12_2/">2</option>${link(1)}` });
  await assert.rejects(tocTtshu8(`${SITE}/book/12/`), /Incomplete chapter list: .*please try again/);
});
