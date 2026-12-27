import test from "node:test";
import assert from "node:assert/strict";
import { bodyBornToBeNovel, tocBornToBeNovel } from "../../src/parsers/borntobenovel.js";
import { mockSite, textOf } from "./_harness.js";

const SITE = "https://borntobenovel.com";
const NOVEL = `${SITE}/novel/demo`;
const STORY = "The invented villain walked along the invented road until the invented lamps were lit, and then she rested for a while.";

test("borntobenovel: lists free chapters ascending, premium chapters left out", async (t) => {
  const table = {
    2: { url: "/novel/demo/chapters/ch-2", is_free: true },
    1: { url: "/novel/demo/chapters/ch-1", is_free: true },
    3: { url: "/novel/demo/chapters/ch-3", is_free: false },
  };
  mockSite(t, { [NOVEL]: `<script>window.chapters = ${JSON.stringify(table)};</script>` });
  assert.deepEqual(await tocBornToBeNovel(NOVEL), [
    { url: `${NOVEL}/chapters/ch-1`, title: "Chapter 1" },
    { url: `${NOVEL}/chapters/ch-2`, title: "Chapter 2" },
  ]);
});

test("borntobenovel: decodes base64 contentData prose", async (t) => {
  const b64 = Buffer.from(`${STORY}\r\n\r\nSecond *invented* paragraph.`).toString("base64");
  mockSite(t, { [`${NOVEL}/chapters/ch-1`]: `<div id="chapterContent"></div><script>const contentData = '${b64}';</script>` });
  const html = await bodyBornToBeNovel(`${NOVEL}/chapters/ch-1`);
  assert.match(textOf(html), /^The invented villain/);
  assert.match(html, /Second \*invented\* paragraph/);
});

test("borntobenovel: premium placeholder is an honest error", async (t) => {
  const b64 = Buffer.from("This chapter is available only with premium subscription.").toString("base64");
  mockSite(t, { [`${NOVEL}/chapters/ch-3`]: `<script>const contentData = '${b64}';</script>` });
  await assert.rejects(bodyBornToBeNovel(`${NOVEL}/chapters/ch-3`), /premium-only/);
});
