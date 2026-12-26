import test from "node:test";
import assert from "node:assert/strict";
import { bodySkynovels, tocSkynovels } from "../../src/parsers/skynovels.js";
import { mockSite } from "./_harness.js";

const API = "https://api.skynovels.net/api";
const chapters = { novel: [{ chapters: [
  { id: 52, chp_number: 2, chp_status: "Active", isVip: "0" },
  { id: 51, chp_number: 1, chp_status: "Active", isVip: 0 },
  { id: 53, chp_number: 3, chp_status: "Draft" },
  { id: 54, chp_number: 4, chp_status: "Active", isVip: "1" },
] }] };
const expected = [
  { url: `${API}/chapters/51`, title: "Capítulo 1" },
  { url: `${API}/chapters/52`, title: "Capítulo 2" },
];

test("skynovels: lists free published chapters in order", async (t) => {
  mockSite(t, { [`${API}/novel-chapters/935`]: chapters });
  assert.deepEqual(await tocSkynovels("https://www.skynovels.net/novelas/935/demo-book"), expected);
});

test("skynovels: finds the book by name when the address has no id", async (t) => {
  mockSite(t, {
    [`${API}/novels?q=demo%20book&limit=10&page=1`]: { novels: [{ id: 1, nvl_name: "demo-book-two" }, { id: 935, nvl_name: "demo-book" }] },
    [`${API}/novel-chapters/935`]: chapters,
  });
  assert.deepEqual(await tocSkynovels("https://www.skynovels.net/novelas/demo-book"), expected);
});

test("skynovels: returns chapter text, and nothing for a locked chapter", async (t) => {
  mockSite(t, {
    [`${API}/chapters/51`]: { chapter: [{ chp_content: "  <p>Hola mundo.</p> " }] },
    [`${API}/chapters/54`]: { chapter: { locked: true, chp_content: "<p>Avance</p>" } },
  });
  assert.equal(await bodySkynovels(`${API}/chapters/51`), "<p>Hola mundo.</p>");
  assert.equal(await bodySkynovels(`${API}/chapters/54`), "");
});

test("skynovels: keeps a prologue numbered 0 and skips entries without a number", async (t) => {
  mockSite(t, { [`${API}/novel-chapters/9`]: { novel: [{ chapters: [{ id: 2, chp_number: 1 }, { id: 1, chp_number: 0 }, { id: 3, chp_number: null }] }] } });
  assert.deepEqual(await tocSkynovels("https://www.skynovels.net/novelas/9/demo"), [
    { url: `${API}/chapters/1`, title: "Capítulo 0" },
    { url: `${API}/chapters/2`, title: "Capítulo 1" },
  ]);
});
