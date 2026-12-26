import test from "node:test";
import assert from "node:assert/strict";
import { tocTeanovel } from "../../src/parsers/teanovel.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.teanovel.com";

test("teanovel: puts the chapter API's rows in reading order", async (t) => {
  mockSite(t, {
    [`${SITE}/novel/demo-book`]: `<a href="/novel/demo-book/99">Latest</a>`,
    [`${SITE}/api/novel/chapter-list?slug=demo-book`]: { data: [{ order: 10, title: "Ten" }, { order: 2 }, { order: 1, title: "One" }] },
  });
  assert.deepEqual(await tocTeanovel(`${SITE}/novel/demo-book/`), [
    { url: `${SITE}/novel/demo-book/1`, title: "One" },
    { url: `${SITE}/novel/demo-book/2`, title: "Chapter 2" },
    { url: `${SITE}/novel/demo-book/10`, title: "Ten" },
  ]);
});

test("teanovel: a reply without rows gives no chapters", async (t) => {
  mockSite(t, { [`${SITE}/api/novel/chapter-list?slug=demo-book`]: { error: "unknown book" } });
  assert.deepEqual(await tocTeanovel(`${SITE}/novel/demo-book`), []);
});
