import test from "node:test";
import assert from "node:assert/strict";
import { bodyMediaminer, tocMediaminer } from "../../src/parsers/mediaminer.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.mediaminer.org";
const STORY = `${SITE}/fanfic/s/demo/1`;

test("mediaminer: lists chapters once, without the repeated chapter number", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="/fanfic/c/demo/one/1/11">One ( Chapter 1 )</a><a href="/fanfic/c/demo/two/1/12">Two ( Chapter 2 )</a>
      <a href="/fanfic/c/demo/one/1/11">Start</a><a href="/fanfic/s/other/2">Other story</a>`,
  });
  assert.deepEqual(await tocMediaminer(STORY), [
    { url: `${SITE}/fanfic/c/demo/one/1/11`, title: "One" },
    { url: `${SITE}/fanfic/c/demo/two/1/12`, title: "Two" },
  ]);
});

test("mediaminer: drops the header lines above the chapter text", async (t) => {
  mockSite(t, {
    [`${SITE}/fanfic/c/demo/one/1/11`]: `<div id="content"><article><h1>Fan Fiction ❯ Demo ❯ One</h1><div>[ A - All Readers ]</div>
      <div class="post-meta">By: Someone</div><div>${prose("Story")}<script>track()</script></div></article></div><footer>Site footer</footer>`,
  });
  assert.equal(textOf(await bodyMediaminer(`${SITE}/fanfic/c/demo/one/1/11`)), textOf(prose("Story")));
});

test("mediaminer: a page without a list or without text is an error", async (t) => {
  mockSite(t, { [STORY]: `<a href="/about">About</a>` });
  await assert.rejects(tocMediaminer(STORY), /no chapters found/);
  await assert.rejects(bodyMediaminer(STORY), /prose not found/);
});
