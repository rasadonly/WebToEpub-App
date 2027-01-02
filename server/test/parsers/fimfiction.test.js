import test from "node:test";
import assert from "node:assert/strict";
import { bodyFimfiction, fimfictionMeta, tocFimfiction } from "../../src/parsers/fimfiction.js";
import { mockSite, prose, textOf } from "./_harness.js";

// Shape mirrors the live /api/story.php answer (verified 2 Jan 2027).
const API = "https://www.fimfiction.net/api/story.php?story=462137";
const story = (over = {}) => ({
  story: {
    id: 462137,
    title: "Demo Empire",
    url: "https://www.fimfiction.net/story/462137/demo-empire",
    short_description: "A demo story.",
    chapter_count: 2,
    content_rating: 1,
    content_rating_text: "Teen",
    author: { id: 7, name: "DemoAuthor" },
    chapters: [
      { id: 101, title: "Chapter One", words: 1000, link: "https://www.fimfiction.net/story/462137/1/demo-empire/chapter-one" },
      { id: 102, title: "Chapter Two", words: 1200, link: "https://www.fimfiction.net/story/462137/2/demo-empire/chapter-two" },
    ],
    ...over,
  },
});

test("fimfiction: TOC and meta come from the story API", async (t) => {
  mockSite(t, { [API]: story() });
  assert.deepEqual(await tocFimfiction("https://www.fimfiction.net/story/462137/demo-empire"), [
    { url: "https://www.fimfiction.net/story/462137/1/demo-empire/chapter-one", title: "Chapter One" },
    { url: "https://www.fimfiction.net/story/462137/2/demo-empire/chapter-two", title: "Chapter Two" },
  ]);
  const meta = await fimfictionMeta("https://www.fimfiction.net/story/462137/1/demo-empire/chapter-one");
  assert.equal(meta.title, "Demo Empire");
  assert.equal(meta.author, "DemoAuthor");
});

test("fimfiction: a mature story is refused whole — TOC, meta and body", async (t) => {
  const requests = mockSite(t, {
    "https://www.fimfiction.net/api/story.php?story=999": story({ id: 999, content_rating: 2, content_rating_text: "Mature" }),
  });
  const isRestricted = (e) => e.restricted === true && e.lockedChapter === true && /mature/.test(e.message);
  await assert.rejects(tocFimfiction("https://www.fimfiction.net/story/999/demo"), isRestricted);
  await assert.rejects(fimfictionMeta("https://www.fimfiction.net/story/999/demo"), isRestricted);
  await assert.rejects(bodyFimfiction("https://www.fimfiction.net/story/999/1/demo/chapter-one"), isRestricted);
  // The chapter page itself is never fetched for a mature story.
  assert.ok(requests.every((r) => r.url.includes("/api/story.php")));
});

test("fimfiction: a chapter list short of chapter_count fails incomplete", async (t) => {
  mockSite(t, { [API]: story({ chapter_count: 5 }) });
  await assert.rejects(
    tocFimfiction("https://www.fimfiction.net/story/462137/demo-empire"),
    /^Error: Incomplete chapter list/
  );
});

test("fimfiction: chapter body reads only the chapter container", async (t) => {
  const chapter = "https://www.fimfiction.net/story/462137/1/demo-empire/chapter-one";
  mockSite(t, {
    [API]: story(),
    [chapter]: `<nav>Site menu</nav><div id="chapter_container"><div class="chapter_content">${prose("Story")}</div><div class="authors_note">Note</div></div>`,
  });
  const text = textOf(await bodyFimfiction(chapter));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu/);
});

test("fimfiction: an address without a story id returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocFimfiction("https://www.fimfiction.net/browse"), []);
  assert.equal(requests.length, 0);
});
