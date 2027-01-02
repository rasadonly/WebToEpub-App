import test from "node:test";
import assert from "node:assert/strict";
import { bodyLiterotica, literoticaMeta, tocLiterotica } from "../../src/parsers/literotica.js";
import { searchLiterotica } from "../../src/search/literotica.js";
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

// --- Bare-domain API route (2 Jan 2027): www HTML is bot-walled, the API
// at literotica.com/api/3 is open. Shapes below mirror the live answers.
const API = "https://literotica.com/api/3";
const params = (o) => `?params=${encodeURIComponent(JSON.stringify(o))}`;
const seriesBlock = {
  meta: { id: 240927473, title: "Demo Series", order: [11, 12] },
  items: [
    { id: 12, title: "Demo 02", url: "demo-02" },
    { id: 11, title: "Demo 01", url: "demo-01" },
  ],
};
const storyPayload = (slug, title, pageText, pages = 1) => ({
  meta: { pages_count: pages },
  submission: { title, authorname: "demoauthor", url: slug, description: "A demo.", series: seriesBlock },
  pageText,
});

test("literotica API: a series id resolves through search to the ordered parts", async (t) => {
  mockSite(t, {
    [`${API}/series/240927473`]: { success: true, data: { id: 240927473, title: "Demo Series", work_count: 2, user: { username: "demoauthor" } } },
    [`${API}/search/stories${params({ q: "Demo Series" })}`]: { data: [
      { title: "Unrelated", url: "unrelated", series: [] },
      { title: "Demo 02", url: "demo-02", series: seriesBlock },
    ] },
    [`${API}/stories/demo-02`]: storyPayload("demo-02", "Demo 02", "text"),
  });
  assert.deepEqual(await tocLiterotica(`${SITE}/series/se/240927473`), [
    { url: `${SITE}/s/demo-01`, title: "Demo 01" },
    { url: `${SITE}/s/demo-02`, title: "Demo 02" },
  ]);
});

test("literotica API: a story in a series lists the whole series; meta names series + author", async (t) => {
  mockSite(t, { [`${API}/stories/demo-01`]: storyPayload("demo-01", "Demo 01", "text") });
  assert.deepEqual(await tocLiterotica(`${SITE}/s/demo-01`), [
    { url: `${SITE}/s/demo-01`, title: "Demo 01" },
    { url: `${SITE}/s/demo-02`, title: "Demo 02" },
  ]);
  const meta = await literoticaMeta(`${SITE}/s/demo-01`);
  assert.equal(meta.title, "Demo Series");
  assert.equal(meta.author, "demoauthor");
});

test("literotica API: a single story is one chapter, its pages joined in order", async (t) => {
  const long = (w) => Array.from({ length: 8 }, (_, i) => `${w} paragraph ${i + 1} with enough invented words to read as prose.`).join("\n\n");
  const single = (pageText, pages) => ({
    meta: { pages_count: pages },
    submission: { title: "Solo", authorname: "demoauthor", url: "solo", series: [] },
    pageText,
  });
  mockSite(t, {
    [`${API}/stories/solo`]: single(`<strong>Solo</strong>\n\n${long("First")}`, 2),
    [`${API}/stories/solo${params({ contentPage: 2 })}`]: single(long("Second"), 2),
  });
  assert.deepEqual(await tocLiterotica(`${SITE}/s/solo`), [{ url: `${SITE}/s/solo`, title: "Solo" }]);
  const text = textOf(await bodyLiterotica(`${SITE}/s/solo`));
  assert.match(text, /^Solo First paragraph 1 .*Second paragraph 8 /);
  assert.match(textOf(await bodyLiterotica(`${SITE}/s/solo?page=2`)), /^Second paragraph 1 [^F]*$/);
});

test("literotica API: a series short of its work_count fails incomplete, never partial", async (t) => {
  mockSite(t, {
    [`${API}/series/240927473`]: { success: true, data: { id: 240927473, title: "Demo Series", work_count: 5, user: { username: "demoauthor" } } },
    [`${API}/search/stories${params({ q: "Demo Series" })}`]: { data: [{ title: "Demo 01", url: "demo-01", series: seriesBlock }] },
    [`${API}/stories/demo-01`]: storyPayload("demo-01", "Demo 01", "text"),
  });
  await assert.rejects(tocLiterotica(`${SITE}/series/se/240927473`), /^Error: Incomplete chapter list/);
});

test("literotica search: series parts collapse to one result, nonsense returns nothing", async (t) => {
  mockSite(t, {
    [`${API}/search/stories${params({ q: "Demo Series" })}`]: { data: [
      { title: "Demo 01", url: "demo-01", authorname: "demoauthor", series: seriesBlock },
      { title: "Demo 02", url: "demo-02", authorname: "demoauthor", series: seriesBlock },
      { title: "Other Tale", url: "other-tale", authorname: "someone", series: [] },
    ] },
    [`${API}/search/stories${params({ q: "zzzzqqqqxxyy" })}`]: { data: [
      { title: "Other Tale", url: "other-tale", authorname: "someone", series: [] },
    ] },
  });
  assert.deepEqual(await searchLiterotica("Demo Series"), [{
    title: "Demo Series",
    url: `${SITE}/series/se/240927473`,
    chapters: 2,
    author: "demoauthor",
    language: "",
    source: "",
  }]);
  assert.deepEqual(await searchLiterotica("zzzzqqqqxxyy"), []);
});
