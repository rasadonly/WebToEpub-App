import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelOnlineFull } from "../../src/parsers/novelonlinefull.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://novelonlinefull.example/novel/demo";

test("novelonlinefull: reads the chapter list once per chapter, without other links", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel/other">Other</a><div id="list-chapter"><ul class="list-chapter"><li><a href="/novel/demo/1"> Chapter  1 </a></li><li><a href="/novel/demo/2">Chapter 2</a></li><li><a href="/novel/demo/1">Chapter 1</a></li></ul></div>` });
  assert.deepEqual(await tocNovelOnlineFull(`${BOOK}/?page=3`), [
    { url: `${BOOK}/1`, title: "Chapter 1" },
    { url: `${BOOK}/2`, title: "Chapter 2" },
  ]);
});

test("novelonlinefull: a page without a list gives no chapters", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel/other">Other</a>` });
  assert.deepEqual(await tocNovelOnlineFull(BOOK), []);
});
