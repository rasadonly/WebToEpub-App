import test from "node:test";
import assert from "node:assert/strict";
import { bodyFanficAuthors, tocFanficAuthors } from "../../src/parsers/fanficauthors.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://writer.fanficauthors.net/Demo";

test("fanficauthors: orders chapters by number and puts the epilogue last", async (t) => {
  mockSite(t, {
    [`${STORY}/index/`]: `<a href="/Demo/Epilogue/">Epilogue</a><a href="/Demo/Chapter_10/">Ten</a><a href="/Demo/Chapter_2/">Two</a>
      <a href="/Demo/Chapter_2/reviews/">Reviews</a><a href="/Other/Chapter_1/">Other story</a>`,
  });
  assert.deepEqual(await tocFanficAuthors(`${STORY}/Chapter_2/`), [
    { url: `${STORY}/Chapter_2/`, title: "Two" },
    { url: `${STORY}/Chapter_10/`, title: "Ten" },
    { url: `${STORY}/Epilogue/`, title: "Epilogue" },
  ]);
});

test("fanficauthors: removes the chapter links inside the story but keeps prose that mentions them", async (t) => {
  const nav = `<div><a href="#">Previous</a> <a href="#">Chapter 1</a> <a href="#">Epilogue</a> <a href="#">Next</a></div>`;
  mockSite(t, {
    [`${STORY}/Chapter_1/`]: `<header>Site header</header><div class="story">${nav}${prose("Story")}<p>Next came Chapter 1 of her life.</p>${nav}</div>`,
  });
  assert.equal(textOf(await bodyFanficAuthors(`${STORY}/Chapter_1/`)), `${textOf(prose("Story"))} Next came Chapter 1 of her life.`);
});

test("fanficauthors: a page without a list or a story is an error", async (t) => {
  mockSite(t, { [`${STORY}/index/`]: `<a href="/about/">About</a>`, [`${STORY}/Chapter_9/`]: "<p>Site page</p>" });
  await assert.rejects(tocFanficAuthors(`${STORY}/`), /no chapters found/);
  await assert.rejects(bodyFanficAuthors(`${STORY}/Chapter_9/`), /prose not found/);
});
