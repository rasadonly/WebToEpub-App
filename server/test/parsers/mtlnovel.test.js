import test from "node:test";
import assert from "node:assert/strict";
import { tocMtlnovel } from "../../src/parsers/mtlnovel.js";
import { mockSite } from "./_harness.js";

const SITE = "https://mtlnovel.me";

test("mtlnovel: reads the chapter list for the book in the address", async (t) => {
  mockSite(t, {
    [`${SITE}/ajax/chapters/?slug=demo-book`]: `<a href="/novel/demo-book">Demo Book</a><a href="/read/demo-book/1"> Chapter 1
      Arrival </a><a href="/read/demo-book/2">Chapter 2</a><a href="/read/demo-book/2">Latest</a>`,
  });
  assert.deepEqual(await tocMtlnovel(`${SITE}/novel/demo-book/`), [
    { url: `${SITE}/read/demo-book/1`, title: "Chapter 1 Arrival" },
    { url: `${SITE}/read/demo-book/2`, title: "Chapter 2" },
  ]);
});

test("mtlnovel: an address without a book is an error", async (t) => {
  mockSite(t, {});
  await assert.rejects(tocMtlnovel(`${SITE}/novels`), /No MTLNovel\.me slug/);
});
