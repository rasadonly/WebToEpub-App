import test from "node:test";
import assert from "node:assert/strict";
import { bodyInkitt, tocInkitt } from "../../src/parsers/inkitt.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://www.inkitt.com/stories/4321";
const API = "https://www.inkitt.com/api/stories/4321";

test("inkitt: reads the chapter list from the story API", async (t) => {
  mockSite(t, { [API]: { chapters: [{ chapter_number: 1, name: "Arrival" }, { chapter_number: 2 }] } });
  assert.deepEqual(await tocInkitt("https://www.inkitt.com/stories/fantasy/4321"), [
    { url: `${STORY}/chapters/1`, title: "Arrival" },
    { url: `${STORY}/chapters/2`, title: "Chapter 2" },
  ]);
});

test("inkitt: falls back to the links on the story page", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="/stories/4321/chapters/1">Arrival</a><a href="/stories/4321/chapters/1">Start reading</a><a href="/stories/4321/chapters/2">Departure</a><a href="/authors/9">Author</a>`,
  });
  assert.deepEqual(await tocInkitt(STORY), [
    { url: `${STORY}/chapters/1`, title: "Arrival" },
    { url: `${STORY}/chapters/2`, title: "Departure" },
  ]);
});

test("inkitt: an address without a story id returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocInkitt("https://www.inkitt.com/genres/fantasy"), []);
  assert.equal(requests.length, 0);
});

test("inkitt: reads only the chapter text", async (t) => {
  mockSite(t, { [`${STORY}/chapters/1`]: `<article>Site menu<div id="chapterText">${prose("Story")}<div class="ad">Buy now</div></div></article>` });
  const text = textOf(await bodyInkitt(`${STORY}/chapters/1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|Buy now/);
});

test("inkitt: retries a chapter that first comes back folded", async (t) => {
  let calls = 0;
  mockSite(t, {
    [`${STORY}/chapters/2`]: () => (++calls === 1
      ? `<div class="story-page-text_folded"><div id="chapterText"></div></div>`
      : `<div id="chapterText">${prose("Unlocked")}</div>`),
  });
  assert.match(textOf(await bodyInkitt(`${STORY}/chapters/2`)), /^Unlocked line 1 /);
});

test("inkitt: a locked chapter is reported, never filled with another story's text", async (t) => {
  const requests = mockSite(t, {
    [`${STORY}/chapters/3`]: `<div class="story-page-text_folded"><div id="chapterText"></div></div><a data-chapter-id="900" href="/stories/1/chapters/1">Another story</a>`,
    "https://www.inkitt.com/api/chapters/3": { text: "Text of an unrelated chapter whose site-wide id happens to be three." },
    "https://www.inkitt.com/api/chapters/900": { text: "Text of the recommended story's chapter, also long enough to pass." },
  });
  await assert.rejects(bodyInkitt(`${STORY}/chapters/3`), (e) => e.lockedChapter === true && /not available without an account/.test(e.message));
  assert.ok(requests.every((r) => !r.url.includes("/api/chapters/")));
});

test("inkitt: uses the chapter API when the page gives the chapter's own id", async (t) => {
  mockSite(t, {
    [`${STORY}/chapters/3`]: `<div data-chapter-id="98765"><div id="chapterText"></div></div>`,
    "https://www.inkitt.com/api/chapters/98765": { chapter: { text: "The harbour was quiet that morning.\nNobody had expected the ship to return." } },
  });
  assert.equal(await bodyInkitt(`${STORY}/chapters/3`), "<p>The harbour was quiet that morning.</p><p>Nobody had expected the ship to return.</p>");
});
