import test from "node:test";
import assert from "node:assert/strict";
import { tocLibread } from "../../src/parsers/libread.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://libread.com/libread/demo-77";
const link = (n, title = `Part ${n}`) => `<a href="/libread/demo-77/chapter-${n}">${title}</a>`;

test("libread: crawls exactly the stated ranges, in chapter order, emitting early", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `<ul id="idData">${link(10)}${link(2)}${link(1)}</ul>` +
      `<a href="/libread/other-5/chapter-3">Other book</a>` +
      `<select id="indexselect"><option value="/libread/demo-77">C.1 - C.40</option>` +
      `<option value="/libread/demo-77/2">C.41 - C.80</option></select>` +
      `<a href="/libread/demo-77/2">Next</a><a href="/libread/demo-77/2">Last</a>`,
    [`${BOOK}/2`]: `<ul id="idData">${link(10, "Part 10")}${link(11)}</ul>`,
  });
  const batches = [];
  const items = await tocLibread(BOOK, { emit: (b) => batches.push(b.map((i) => i.title)) });
  assert.deepEqual(items, [1, 2, 10, 11].map((n) => ({ url: `${BOOK}/chapter-${n}`, title: `Part ${n}` })));
  // First range emits before the rest is crawled; no speculative pages.
  assert.deepEqual(batches[0], ["Part 1", "Part 2", "Part 10"]);
  assert.ok(!requests.some((r) => r.url.endsWith("/3")), JSON.stringify(requests.map((r) => r.url)));
});

test("libread: latest-chapters and Read-first links do not pollute range 1", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/libread/demo-77/chapter-1">Read first</a>` +
      `<ul><li>${link(9)}</li><li>${link(8)}</li></ul>` +
      `<ul id="idData"><li>${link(1)}</li><li>${link(2)}</li></ul>` +
      `<select id="indexselect"><option value="/libread/demo-77">C.1 - C.40</option></select>`,
  });
  assert.deepEqual((await tocLibread(BOOK)).map((i) => i.title), ["Part 1", "Part 2"]);
});

test("libread: clamped repeats past the end read as the end, not new chapters", async (t) => {
  // No stated total: ranges past the end serve the last range again
  // (live behaviour). Judging against page 1 alone looped to the cap.
  const requests = mockSite(t, {
    [BOOK]: link(1),
    [`${BOOK}/2`]: link(2),
    [`${BOOK}/3`]: link(2),
    [`${BOOK}/4`]: link(2),
    [`${BOOK}/5`]: link(2),
    [`${BOOK}/6`]: link(2),
    [`${BOOK}/7`]: link(2),
    [`${BOOK}/8`]: link(2),
    [`${BOOK}/9`]: link(2),
  });
  assert.deepEqual((await tocLibread(BOOK)).map((i) => i.title), ["Part 1", "Part 2"]);
  assert.ok(requests.length <= 12, `requests: ${requests.length}`);
});

test("libread: a range/chapter address resolves to the book", async (t) => {
  mockSite(t, {
    [BOOK]: `<ul id="idData">${link(1)}</ul><select id="indexselect"><option value="/libread/demo-77">C.1 - C.40</option></select>`,
  });
  assert.deepEqual((await tocLibread(`${BOOK}/chapter-01`)).map((i) => i.title), ["Part 1"]);
  assert.deepEqual((await tocLibread(`${BOOK}/2`)).map((i) => i.title), ["Part 1"]);
});

test("libread: a range that never loads is an error, not a short book", async (t) => {
  mockSite(t, {
    [BOOK]: `${link(1)}<a href="/libread/demo-77/2">Last</a>`,
    [`${BOOK}/2`]: () => new Response("down", { status: 500 }),
  });
  await assert.rejects(tocLibread(BOOK), /Incomplete .*chapter list/);
});
