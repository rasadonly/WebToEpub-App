import test from "node:test";
import assert from "node:assert/strict";
import { tocMtlNovel } from "../../src/parsers/mtl-novel.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://mtl-novel.example/novel/demo";

test("mtl-novel: keeps every chapter in the list, once, in page order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a class="ch-link" href="/novel/demo/9">Latest</a><div class="ch-list"><a class="ch-link" href="/novel/demo/1"> Chapter 1
      <span>Start</span></a><a class="ch-link" href="/novel/demo/2">Chapter 2</a><a class="ch-link" href="/novel/demo/1">Again</a><a href="/login">Login</a></div>`,
  });
  assert.deepEqual(await tocMtlNovel(BOOK), [
    { url: `${BOOK}/1`, title: "Chapter 1 Start" },
    { url: `${BOOK}/2`, title: "Chapter 2" },
  ]);
});
