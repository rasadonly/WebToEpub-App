import test from "node:test";
import assert from "node:assert/strict";
import { tocFicbook } from "../../src/parsers/ficbook.js";
import { mockSite } from "./_harness.js";

const STORY = "https://ficbook.net/readfic/demo-1";

test("ficbook: lists each part once, ignoring comment links", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="/readfic/other/5#part_content">Other story</a><ul>
      <li class="part"><a href="/readfic/demo-1/501#part_content">Arrival</a><a href="/readfic/demo-1/501#comments">3 comments</a></li>
      <li class="part"><a href="/readfic/demo-1/777#part_content">Departure</a></li></ul>`,
  });
  assert.deepEqual(await tocFicbook(`${STORY}/777?x=1`), [
    { url: `${STORY}/501`, title: "Arrival" },
    { url: `${STORY}/777`, title: "Departure" },
  ]);
});

test("ficbook: a one-part story is its own chapter", async (t) => {
  mockSite(t, { [STORY]: `<a href="/authors/1">Author</a><h2>Часть 1</h2><div class="part_text">Text</div>` });
  assert.deepEqual(await tocFicbook(STORY), [{ url: STORY, title: "Часть 1" }]);
});

test("ficbook: a page without parts is an error", async (t) => {
  mockSite(t, { [STORY]: "<p>Closed by the author</p>" });
  await assert.rejects(tocFicbook(STORY), /no parts found/);
});
