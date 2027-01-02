import test from "node:test";
import assert from "node:assert/strict";
import { bodyInkitt, inkittChapterAllowed, inkittMeta, tocInkitt } from "../../src/parsers/inkitt.js";
import { searchInkitt } from "../../src/search/inkitt.js";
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

// --- Premium guard + author meta + search attempt (2 Jan 2027, step4a) ---

test("inkitt: charged/app-only API chapters are excluded, free ones listed", async (t) => {
  mockSite(t, { [API]: { chapters: [
    { chapter_number: 1, name: "Arrival" },
    { chapter_number: 2, name: "Points of No Return" },
    { chapter_number: 3, name: "Locked", charged: true },
    { chapter_number: 4, name: "App Only", access: "Continue reading in the app" },
    { chapter_number: 5, name: "Priced", points: 30 },
  ] } });
  const items = await tocInkitt(STORY);
  assert.deepEqual(items.map((i) => i.title), ["Arrival", "Points of No Return"]);
  assert.equal(items.excludedCount, 3);
});

test("inkitt: a wholly charged story is refused, never listed", async (t) => {
  mockSite(t, { [API]: { chapters: [{ chapter_number: 1, name: "Locked", charged: true }] } });
  await assert.rejects(tocInkitt(STORY), (e) => e.restricted === true && /charged or app-only/.test(e.message));
});

test("inkitt: charged rows are dropped from the scraped chapter list", async (t) => {
  mockSite(t, {
    [STORY]: `<ul>
      <li><a href="/stories/4321/chapters/1">Arrival</a></li>
      <li><a href="/stories/4321/chapters/2">Departure</a> <span>Unlock with Points</span></li>
      <li><a href="/stories/4321/chapters/3">Return</a> <span>Continue reading in the app</span></li>
    </ul>`,
  });
  const items = await tocInkitt(STORY);
  assert.deepEqual(items, [{ url: `${STORY}/chapters/1`, title: "Arrival" }]);
  assert.equal(items.excludedCount, 2);
  assert.equal(inkittChapterAllowed("<span>Galatea</span>", `${STORY}/chapters/9`), false);
  assert.equal(inkittChapterAllowed("<span>Free</span>", `${STORY}/chapters/9`), true);
  assert.equal(inkittChapterAllowed("", "https://www.inkitt.com/stories/4321"), false);
});

test("inkitt: a paywall chapter body is refused at once, never retried into text", async (t) => {
  const requests = mockSite(t, {
    [`${STORY}/chapters/9`]: `<div id="chapterText"></div><p>This chapter is partially charged. Continue reading in the app.</p>`,
  });
  await assert.rejects(bodyInkitt(`${STORY}/chapters/9`),
    (e) => e.lockedChapter === true && /charged or app-only/.test(e.message));
  assert.equal(requests.filter((r) => r.url === `${STORY}/chapters/9`).length, 1);
});

test("inkitt: meta author comes from the API, never the Author Subscriptions nav", async (t) => {
  mockSite(t, { [API]: { title: "Demo Tale", author: { name: "Real Author" }, chapters: [] } });
  const meta = await inkittMeta(STORY);
  assert.equal(meta.title, "Demo Tale");
  assert.equal(meta.author, "Real Author");
});

test("inkitt: meta HTML fallback rejects nav junk and takes the author link", async (t) => {
  mockSite(t, {
    [STORY]: `<nav><a href="/author-subscriptions">Author Subscriptions</a></nav>
      <h1>Demo Tale</h1><a href="/authors/77">Real Author</a>`,
  });
  const meta = await inkittMeta(STORY);
  assert.equal(meta.title, "Demo Tale");
  assert.equal(meta.author, "Real Author");
});

test("inkitt search: matching free cards only, nonsense returns nothing", async (t) => {
  const page = `<ul>
    <li><a href="/stories/111">Demo Tale</a></li>
    <li><a href="/stories/222">Demo Charged</a><span>Partially charged — continue in the app</span></li>
    <li><a href="/stories/333">Other Story</a></li>
  </ul>`;
  mockSite(t, {
    "https://www.inkitt.com/search?q=Demo": page,
    "https://www.inkitt.com/search?q=zzzzqqqqxxyy": page,
  });
  assert.deepEqual(await searchInkitt("Demo"), [{
    title: "Demo Tale", url: "https://www.inkitt.com/stories/111",
    chapters: 0, author: "", language: "", source: "",
  }]);
  assert.deepEqual(await searchInkitt("zzzzqqqqxxyy"), []);
});
