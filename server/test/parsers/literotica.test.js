import test from "node:test";
import assert from "node:assert/strict";
import { bodyLiterotica, tocLiterotica } from "../../src/parsers/literotica.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.literotica.com";
const SERIES = `${SITE}/series/se/123`;
const seriesPage = `<section><h2>Table of Contents</h2><div><a href="/s/demo-ch-01">Part One</a><a href="/s/demo-ch-02">Part Two</a>
  <a href="/s/demo-ch-02/comments">Comments</a><a href="/s/demo-ch-01?dialog=new-story">Add</a></div></section><footer><a href="/s/unrelated">Unrelated</a></footer>`;
const chapters = [{ url: `${SITE}/s/demo-ch-01`, title: "Part One" }, { url: `${SITE}/s/demo-ch-02`, title: "Part Two" }];

test("literotica: a series lists only its table of contents", async (t) => {
  mockSite(t, { [SERIES]: seriesPage });
  assert.deepEqual(await tocLiterotica(SERIES), chapters);
});

test("literotica: a story in a series leads to the whole series", async (t) => {
  mockSite(t, { [`${SITE}/s/demo-ch-02`]: `<h1>Part Two</h1><a href="/series/se/123">Series</a>`, [SERIES]: seriesPage });
  assert.deepEqual(await tocLiterotica(`${SITE}/s/demo-ch-02`), chapters);
});

test("literotica: a single story lists its own pages", async (t) => {
  const story = `${SITE}/s/demo`;
  mockSite(t, { [story]: `<h1>Demo</h1><a href="/s/demo?page=2">2</a><a href="/s/demo?page=3">3</a><a href="/s/unrelated?page=9">9</a>` });
  assert.deepEqual(await tocLiterotica(story), [
    { url: `${story}?page=1`, title: "Demo" }, { url: `${story}?page=2`, title: "Page 2" }, { url: `${story}?page=3`, title: "Page 3" },
  ]);
});

test("literotica: reads only the story text", async (t) => {
  mockSite(t, { [`${SITE}/s/demo`]: `<nav>Site menu</nav><div class="_article__content_1x">${prose("Story")}<div class="ads">Advert</div></div><div>Comments</div>` });
  const text = textOf(await bodyLiterotica(`${SITE}/s/demo`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|Advert|Comments/);
});

const pages = (word, links = "") => `<div class="article__content">${prose(word)}</div>${links}`;

test("literotica: a story address reads all its pages in order", async (t) => {
  const story = `${SITE}/s/demo-ch-01`;
  mockSite(t, {
    [story]: pages("First", '<a href="/s/demo-ch-01?page=2">2</a><a href="/s/unrelated?page=9">9</a>'),
    [`${story}?page=2`]: pages("Second", '<a href="/s/demo-ch-01?page=3">3</a>'),
    [`${story}?page=3`]: pages("Third"),
  });
  assert.match(textOf(await bodyLiterotica(story)), /^First line 1 .*First line 12 .*Second line 1 .*Third line 12 /);
  assert.match(textOf(await bodyLiterotica(`${story}?page=1`)), /^First line 1 [^S]*$/);
  assert.match(textOf(await bodyLiterotica(`${story}?page=2`)), /^Second line 1 [^FT]*$/);
});

test("literotica: a page that fails or is empty fails the chapter", async (t) => {
  const story = `${SITE}/s/demo-ch-01`;
  const next = '<a href="/s/demo-ch-01?page=2">2</a>';
  mockSite(t, { [story]: pages("First", next), [`${SITE}/s/demo-ch-02`]: pages("First", next.replace("01", "02")), [`${SITE}/s/demo-ch-02?page=2`]: "<p>Try later</p>" });
  await assert.rejects(bodyLiterotica(story), /Incomplete chapter: page 2/);
  await assert.rejects(bodyLiterotica(`${SITE}/s/demo-ch-02`), /Incomplete chapter: page 2/);
});
