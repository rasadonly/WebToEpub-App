import test from "node:test";
import assert from "node:assert/strict";
import { bodyPhoenixsong, tocPhoenixsong } from "../../src/parsers/phoenixsong.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://phoenixsong.net/fanfiction/story.php";

test("phoenixsong: reads the chapters from the chapter menu only", async (t) => {
  mockSite(t, {
    [`${STORY}?sid=1`]: `<a href="story.php?sid=2">Other story</a><select name="sort"><option value="?sort=new">Newest</option></select>
      <select name="chao"><option value="story.php?sid=1&amp;ch=1">One</option><option value="story.php?sid=1&amp;ch=2"></option>
      <option value="story.php?sid=1&amp;ch=1">One again</option></select>`,
  });
  assert.deepEqual(await tocPhoenixsong(`${STORY}?sid=1`), [
    { url: `${STORY}?sid=1&ch=1`, title: "One" },
    { url: `${STORY}?sid=1&ch=2`, title: "Chapter 2" },
  ]);
});

test("phoenixsong: skips the story details but keeps the same words inside the prose", async (t) => {
  mockSite(t, {
    [`${STORY}?sid=1&ch=1`]: `<body><div>Site menu</div><p>Author: Someone</p><p>Rating: PG</p><p>---</p><center><p>"Oh."</p></center>${prose("Story")}<p>Status: unknown, she wrote.</p></body>`,
  });
  assert.equal(textOf(await bodyPhoenixsong(`${STORY}?sid=1&ch=1`)), `"Oh." ${textOf(prose("Story"))} Status: unknown, she wrote.`);
});

test("phoenixsong: a page without a menu or without prose is an error", async (t) => {
  mockSite(t, { [`${STORY}?sid=3`]: `<body><p>Author: Someone</p><p>---</p></body>` });
  await assert.rejects(tocPhoenixsong(`${STORY}?sid=3`), /no chapters found/);
  await assert.rejects(bodyPhoenixsong(`${STORY}?sid=3`), /prose not found/);
});
