import test from "node:test";
import assert from "node:assert/strict";
import { bodyRaeiNovels, raeiSlug, tocRaeiNovels } from "../../src/parsers/raeinovels.js";
import { mockSite, textOf } from "./_harness.js";

const SITE = "https://raeinovels.com";
const API = "https://api.raeinovels.com/novels/demo";
const STORY = "The invented veteran walked along the invented road until the invented lamps were lit, and then he rested for a while.";

test("raeinovels: TOC runs initial to last posted chapter, premium-ahead left out", async (t) => {
  mockSite(t, { [`${API}?public=true`]: { success: true, data: { initialChapterNumber: 0, stats: { postedChapters: 3, lastPostedChapterNumber: 2 } } } });
  assert.deepEqual(await tocRaeiNovels(`${SITE}/novel/demo`), [
    { url: `${SITE}/novel/demo/0`, title: "Chapter 0" },
    { url: `${SITE}/novel/demo/1`, title: "Chapter 1" },
    { url: `${SITE}/novel/demo/2`, title: "Chapter 2" },
  ]);
});

test("raeinovels: chapter prose comes from API markdown", async (t) => {
  mockSite(t, { [`${API}/chapters/1?public=true`]: { success: true, data: { chapterContentMarkdown: `${STORY}\n\nSalt & <pepper>` } } });
  const html = await bodyRaeiNovels(`${SITE}/novel/demo/1`);
  assert.match(textOf(html), /^The invented veteran/);
  assert.match(html, /Salt &amp; &lt;pepper&gt;/);
});

test("raeinovels: slug parsing and empty chapter error", async (t) => {
  assert.equal(raeiSlug(`${SITE}/novel/demo/12`), "demo");
  mockSite(t, { [`${API}/chapters/9?public=true`]: { success: true, data: { chapterContentMarkdown: "" } } });
  await assert.rejects(bodyRaeiNovels(`${SITE}/novel/demo/9`), /no readable content/);
});
