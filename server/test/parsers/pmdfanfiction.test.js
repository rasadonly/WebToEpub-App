import test from "node:test";
import assert from "node:assert/strict";
import { tocPmdfanfiction } from "../../src/parsers/pmdfanfiction.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://pmdfanfiction.com/story/demo/";

test("pmdfanfiction: a chapter address lists the whole story once, in page order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/story/other/part-1/">Other story</a><a href="/story/demo/">Demo</a><a href="/story/demo/prologue/">Prologue</a>
      <a href="/story/demo/part-1/"></a><a href="/story/demo/prologue/#comments">Comments</a><a href="/story/demo/part-1/edit/">Edit</a>`,
  });
  assert.deepEqual(await tocPmdfanfiction(`${BOOK}part-1/`), [
    { url: `${BOOK}prologue/`, title: "Prologue" },
    { url: `${BOOK}part-1/`, title: "part-1" },
  ]);
});

test("pmdfanfiction: a wrong address or an empty story is an error", async (t) => {
  mockSite(t, { [BOOK]: "<p>Nothing yet</p>" });
  await assert.rejects(tocPmdfanfiction("https://pmdfanfiction.com/author/demo/"), /no story slug/);
  await assert.rejects(tocPmdfanfiction(BOOK), /no chapters found/);
});
