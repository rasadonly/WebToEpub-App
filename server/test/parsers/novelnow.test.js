import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelnow, NOVELNOW_CONTENT_KEY, tocNovelnow } from "../../src/parsers/novelnow.js";
import { mockSite } from "./_harness.js";

const STORY = "https://www.novelnow.com/story/demo_book_42";
const QUERY = "?risk=5&country=us&product=novelfun";

test("novelnow: builds chapter addresses from the API list", async (t) => {
  mockSite(t, { [`https://api.lyramob.com/v1/chapters/42${QUERY}`]: { data: { chapters: [{ id: 7, name: "Chapter 1: It's Time!" }, { id: 8, name: "Chapter 2" }] } } });
  assert.deepEqual(await tocNovelnow(STORY), [
    { url: `${STORY}/chapter-1-it-s-time_7`, title: "Chapter 1: It's Time!" },
    { url: `${STORY}/chapter-2_8`, title: "Chapter 2" },
  ]);
});

test("novelnow: decodes the scrambled text into escaped paragraphs", async (t) => {
  const scrambled = Buffer.from("Café & <tea>\n\n  Second line  \n").map((b, i) => b ^ NOVELNOW_CONTENT_KEY.charCodeAt(i % NOVELNOW_CONTENT_KEY.length));
  mockSite(t, { [`https://s.lyramob.com/content/42/7${QUERY}`]: new Response(scrambled) });
  assert.equal(await bodyNovelnow(`${STORY}/chapter-1_7`), "<p>Café &amp; &lt;tea&gt;</p>\n<p>Second line</p>");
});

test("novelnow: a missing chapter is a 404 error, not decoded as text", async (t) => {
  mockSite(t, {});
  await assert.rejects(bodyNovelnow(`${STORY}/chapter-9_9`), { status: 404 });
});
