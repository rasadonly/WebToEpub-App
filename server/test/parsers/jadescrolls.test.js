import test from "node:test";
import assert from "node:assert/strict";
import { bodyJadeScrolls, tocJadeScrolls } from "../../src/parsers/jadescrolls.js";
import { mockSite } from "./_harness.js";

const API = "https://api.jadescrolls.com/api";
const BOOK = "https://jadescrolls.com/novel/demo";

test("jadescrolls: joins the list pages in reading order and skips drafts", async (t) => {
  const list = (page) => `${API}/novels-chapter/7/chapters/list?page=${page}&limit=1000`;
  mockSite(t, {
    [`${API}/novels?slug=demo`]: { id: 7 },
    [list(1)]: { meta: { total_pages: 2 }, data: [{ slug: "c4", chapter_number: 4, status: "DRAFT" }, { slug: "c3", chapter_number: 3, title: "Three", status: "PUBLISHED" }] },
    [list(2)]: { meta: { total_pages: 2 }, data: [{ slug: "c2", chapter_number: 2 }, { slug: "c1", chapter_number: 1, title: "One" }] },
  });
  assert.deepEqual(await tocJadeScrolls(BOOK), [
    { url: `${BOOK}/c1`, title: "One" },
    { url: `${BOOK}/c2`, title: "Chapter 2" },
    { url: `${BOOK}/c3`, title: "Three" },
  ]);
});

test("jadescrolls: drops the repeated chapter heading from the text", async (t) => {
  mockSite(t, {
    [`${API}/novels?slug=body-demo`]: { id: 8 },
    [`${API}/novels-chapter/8/chapters/c1`]: { type: "FREE", content: "<p>Chapter 1</p><p><br></p><p></p><p>The story opens.</p><p>Chapter 1 was long.</p>" },
  });
  assert.equal(await bodyJadeScrolls("https://jadescrolls.com/novel/body-demo/c1"), "<p>The story opens.</p><p>Chapter 1 was long.</p>");
});

test("jadescrolls: a premium chapter is refused, not saved as a preview", async (t) => {
  mockSite(t, {
    [`${API}/novels?slug=paid-demo`]: { id: 9 },
    [`${API}/novels-chapter/9/chapters/c5`]: { type: "PREMIUM", content: "<p>Preview</p>" },
  });
  await assert.rejects(bodyJadeScrolls("https://jadescrolls.com/novel/paid-demo/c5"), /locked on JadeScrolls/);
});
