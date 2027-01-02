import test from "node:test";
import assert from "node:assert/strict";
import { bodyNoveli, noveliChapterSlug, noveliNovelMeta, noveliNovelSlug, tocNoveli } from "../../src/parsers/noveli.js";
import { setFetchChapterContent } from "../../src/parsers/_shared.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://noveli.to";
const API = `${SITE}/api/novels/demo`;
const STORY = "The invented traveller walked along the invented road until the invented lamps were lit, and then she rested for a while.";

test("noveli: lists API chapters in order and skips entries without an address", async (t) => {
  mockSite(t, {
    [`${API}/chapters`]: { chapters: [
      { slug: "one-3", title: "Arrival", chapter_number: 1 },
      { title: "Draft", chapter_number: 2 },
      { slug: "two-4", title: "", chapter_number: 3 },
    ] },
  });
  const items = await tocNoveli(`${SITE}/novel/demo`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${SITE}/novel/demo/one-3`, "Arrival"],
    [`${SITE}/novel/demo/two-4`, "Chapter 3"],
  ]);
});

test("noveli: drops reader settings and invisible characters, and escapes the text", async (t) => {
  mockSite(t, {
    [`${API}/chapters/one-3`]: { chapter: { title: "Arrival", paragraphs: [
      { text: "Provided by Noveli.to" }, { text: "Font Size" }, { text: "16px" },
      { text: `\u200B${STORY.replace("invented", "inv\u200Dented")}` }, { text: "Salt & <pepper>" },
      { text: "If you want to support more free releases please read on Noveli.to" },
    ] } },
  });
  assert.equal(await bodyNoveli(`${SITE}/novel/demo/one-3`), `<p>${STORY}</p><p>Salt &amp; &lt;pepper&gt;</p>`);
});

test("noveli: a chapter holding only its title is read from its source site", async (t) => {
  const source = "https://source.example/demo/1";
  const asked = [];
  setFetchChapterContent(async (url) => { asked.push(url); return prose("Source"); });
  t.after(() => setFetchChapterContent(null));
  mockSite(t, { [`${API}/chapters/one-3`]: { chapter: { title: "Arrival", source_url: source, paragraphs: [{ text: "Settings" }, { text: "Arrival" }] } } });
  assert.match(textOf(await bodyNoveli(`${SITE}/novel/demo/one-3`)), /^Source line 1 .*Source line 12 /);
  assert.deepEqual(asked, [source]);
});

test("noveli: an empty chapter without a source is an error", async (t) => {
  mockSite(t, { [`${API}/chapters/one-3`]: { chapter: { title: "Arrival", paragraphs: [{ text: "Settings" }] } } });
  await assert.rejects(bodyNoveli(`${SITE}/novel/demo/one-3`), /no readable content/);
});

test("noveli: reads slugs and book details", async (t) => {
  assert.equal(noveliNovelSlug(`${SITE}/novels/demo?tab=1`), "demo");
  assert.equal(noveliChapterSlug(`${SITE}/novel/demo/one-3#top`), "one-3");
  assert.equal(noveliChapterSlug(`${SITE}/novel/demo`), null);
  mockSite(t, { [API]: { data: { title: "Demo", author: "A. Writer", cover_image: "/c.jpg", description: "<p>Two</p><p>parts</p>" } } });
  assert.deepEqual(await noveliNovelMeta("demo"), { title: "Demo", author: "A. Writer", cover: `${SITE}/c.jpg`, description: "Two parts" });
});

test("noveli: moves to the next proxy when one answers with a web page", async (t) => {
  let calls = 0;
  mockSite(t, { [`${API}/chapters`]: () => (++calls === 1 ? "<p>Proxy page</p>" : { chapters: [{ slug: "one-3", title: "Arrival" }] }) });
  assert.deepEqual((await tocNoveli(`${SITE}/novel/demo`)).map((i) => i.title), ["Arrival"]);
  assert.equal(calls, 2);
});

test("noveli: a chapter caught in a block is read once the block is over", async (t) => {
  let calls = 0;
  mockSite(t, { [`${API}/chapters/one-3`]: () => (++calls < 3 ? new Response("<h1>Blocked by anti-bot protection</h1>", { status: 502 }) : { chapter: { title: "Arrival", paragraphs: [{ text: STORY }] } }) });
  assert.equal(await bodyNoveli(`${SITE}/novel/demo/one-3`), `<p>${STORY}</p>`);
  assert.equal(calls, 3);
});

test("noveli: duplicate chapter slugs are listed once", async (t) => {
  mockSite(t, {
    [`${API}/chapters`]: { chapters: [
      { slug: "one-3", title: "Arrival", chapter_number: 1 },
      { slug: "one-3", title: "Arrival", chapter_number: 2 },
      { slug: "two-4", title: "Next", chapter_number: 3 },
    ] },
  });
  assert.deepEqual((await tocNoveli(`${SITE}/novel/demo`)).map((i) => i.title), ["Arrival", "Next"]);
});
