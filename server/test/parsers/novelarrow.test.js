import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelArrow, tocNovelArrow } from "../../src/parsers/novelarrow.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novelarrow.com";
const API = `${SITE}/api-web/novels/demo/chapters`;

test("novelarrow: lists the API chapters and skips entries without an id", async (t) => {
  mockSite(t, { [`${API}?sort=asc`]: { items: [{ chapter_id: "c1", chapter_title: "Start" }, { chapter_title: "Decoy" }, { chapter_id: "c2", title: "Middle" }, { chapter_id: "c3" }] } });
  assert.deepEqual(await tocNovelArrow(`${SITE}/novel/demo/`), [
    { url: `${API}/c1`, title: "Start" },
    { url: `${API}/c2`, title: "Middle" },
    { url: `${API}/c3`, title: "Chapter 3" },
  ]);
});

test("novelarrow: returns only the chapter text, or nothing when it is missing", async (t) => {
  mockSite(t, {
    [`${API}/c1`]: { item: { novel: "Demo", chapterInfo: { chapter_title: "Start", chapter_content: "<p>Arrow text.</p>" } } },
    [`${API}/c2`]: { item: null },
  });
  assert.equal(await bodyNovelArrow(`${API}/c1`), "<p>Arrow text.</p>");
  assert.equal(await bodyNovelArrow(`${API}/c2`), "");
});
