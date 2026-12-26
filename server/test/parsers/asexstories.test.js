import test from "node:test";
import assert from "node:assert/strict";
import { tocAsexstories } from "../../src/parsers/asexstories.js";
import { mockSite } from "./_harness.js";

const STORY = "https://www.asexstories.com/demo/story1.html";

test("asexstories: the story page is its own single chapter", async (t) => {
  mockSite(t, { [STORY]: `<html><head><title> A Demo Story </title></head><body><a href="/demo/story2.html">Another story</a></body></html>` });
  assert.deepEqual(await tocAsexstories(`${STORY}#top`), [{ url: STORY, title: "A Demo Story" }]);
});

test("asexstories: a page without a title gets a plain name", async (t) => {
  mockSite(t, { [STORY]: "<p>Invented text</p>" });
  assert.deepEqual(await tocAsexstories(STORY), [{ url: STORY, title: "Story" }]);
});
