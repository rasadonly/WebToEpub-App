import test from "node:test";
import assert from "node:assert/strict";
import { tocLibread } from "../../src/parsers/libread.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://libread.com/libread/demo-77";
const link = (n, title = `Part ${n}`) => `<a href="/libread/demo-77/chapter-${n}">${title}</a>`;

test("libread: walks the ranges until one adds nothing, in chapter order", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `${link(10, "10")}${link(2)}${link(1)}<a href="/libread/other-5/chapter-3">Other book</a><a href="/libread/demo-77/2">Next range</a>`,
    [`${BOOK}/2`]: link(10, "Part 10") + link(11),
    [`${BOOK}/3`]: link(11),
  });
  assert.deepEqual(await tocLibread(BOOK), [1, 2, 10, 11].map((n) => ({ url: `${BOOK}/chapter-${n}`, title: `Part ${n}` })));
  assert.ok(requests.length <= 25); // speculative parallel ranges past the end
});

test("libread: a range that never loads is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: link(1), [`${BOOK}/2`]: () => new Response("down", { status: 500 }) });
  await assert.rejects(tocLibread(BOOK), /Incomplete chapter list/);
});
