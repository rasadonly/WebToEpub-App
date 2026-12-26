import test from "node:test";
import assert from "node:assert/strict";
import { bodyLcfanfic, tocLcfanfic } from "../../src/parsers/lcfanfic.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://www.lcfanfic.com/stories/2001/demo.html";

test("lcfanfic: a story is one chapter named after its heading", async (t) => {
  mockSite(t, { [STORY]: `<title>Page title</title><a href="/index.html">Archive</a><h1>Demo  Story</h1>` });
  assert.deepEqual(await tocLcfanfic(`${STORY}#top`), [{ url: STORY, title: "Demo Story" }]);
});

test("lcfanfic: uses the page title without the author when there is no heading", async (t) => {
  mockSite(t, { [STORY]: `<title>Demo Story by Some Writer</title><main></main>` });
  assert.deepEqual(await tocLcfanfic(STORY), [{ url: STORY, title: "Demo Story" }]);
});

test("lcfanfic: drops the story header but keeps the prose", async (t) => {
  mockSite(t, {
    [STORY]: `<nav>Archive menu</nav><main><h1>Demo Story</h1><p>By Some Writer</p><p>Rated: G</p><p>Summary: A demo.</p><p></p><p>Story Size: 3 KB</p>${prose("Story")}<script>track()</script></main>`,
  });
  assert.match(textOf(await bodyLcfanfic(STORY)), /^Story line 1 .*Story line 12 is an invented sentence used only for testing\.$/);
});

test("lcfanfic: a page without story text is an error", async (t) => {
  mockSite(t, { [STORY]: `<main><h1>Demo Story</h1><p>By Some Writer</p></main>` });
  await assert.rejects(bodyLcfanfic(STORY), /prose not found/);
});
