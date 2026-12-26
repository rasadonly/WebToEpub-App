import test from "node:test";
import assert from "node:assert/strict";
import { bodyUtopiastories, tocUtopiastories } from "../../src/parsers/utopiastories.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://utopiastories.com/code/show_story.asp?recid=7";

test("utopiastories: a story is one chapter named after the page", async (t) => {
  mockSite(t, { [STORY]: `<html><head><title> Demo Story </title></head><body><a href="/other">Other</a></body></html>` });
  assert.deepEqual(await tocUtopiastories(`${STORY}#top`), [{ url: STORY, title: "Demo Story" }]);
});

test("utopiastories: keeps the paragraphs of the largest block", async (t) => {
  mockSite(t, { [STORY]: `<body><div><p>Site menu</p></div><div><script>var ad = 1;</script>${prose("Story")}<span>Copyright notice</span></div></body>` });
  const text = textOf(await bodyUtopiastories(STORY));
  assert.match(text, /^Story line 1 .*Story line 12 .*testing\.$/);
  assert.doesNotMatch(text, /Site menu|var ad|Copyright/);
});

test("utopiastories: reads a story without paragraph tags, and rejects a page without one", async (t) => {
  const lines = textOf(prose("Plain")).replace(/testing\. /g, "testing.<br>");
  mockSite(t, { [STORY]: `<body><div><script>var ad = 1;</script>${lines}</div></body>`, [`${STORY}8`]: "<div>Gone</div>" });
  const text = textOf(await bodyUtopiastories(STORY));
  assert.match(text, /^Plain line 1 .*Plain line 12 /);
  assert.doesNotMatch(text, /var ad/);
  await assert.rejects(bodyUtopiastories(`${STORY}8`), /prose not found/);
});
