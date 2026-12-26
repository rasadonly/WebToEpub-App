import test from "node:test";
import assert from "node:assert/strict";
import { tocFictionmania } from "../../src/parsers/fictionmania.js";
import { mockSite } from "./_harness.js";

const STORY = "https://fictionmania.tv/stories/readtextstory.html?storyID=123";

test("fictionmania: a story is one chapter named after the page title", async (t) => {
  mockSite(t, { [STORY]: `<title>FictionMania Story: Demo Story</title><a href="?storyID=124">Another story</a><pre>Text</pre>` });
  assert.deepEqual(await tocFictionmania(`${STORY}#top`), [{ url: STORY, title: "Demo Story" }]);
});

test("fictionmania: an untitled page still gets a chapter name", async (t) => {
  mockSite(t, { [STORY]: "<pre>Text</pre>" });
  assert.deepEqual(await tocFictionmania(STORY), [{ url: STORY, title: "Story" }]);
});
