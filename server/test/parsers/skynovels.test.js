import test from "node:test";
import assert from "node:assert/strict";
import { bodySkynovels, searchSkynovels, tocSkynovels } from "../../src/parsers/skynovels.js";
import { mockSite } from "./_harness.js";

const API = "https://api.skynovels.net/v1";
const chapters = [
  { id: 52, number: 2, title: "Capítulo 2", is_vip: false, min_tier: "none" },
  { id: 51, number: 1, title: "Capítulo 1", is_vip: false, min_tier: "none" },
  { id: 53, number: 3, title: "Capítulo 3", is_vip: true, min_tier: "none" },
  { id: 54, number: 4, title: "Capítulo 4", is_vip: false, min_tier: "gold" },
  { id: 55, number: 5, title: "Capítulo 5", is_vip: false, min_tier: "none", early_access_until: "2999-01-01T00:00:00Z" },
  { id: 56, number: 6, title: "Capítulo 6", is_vip: false, min_tier: "none", locked: true },
];
const expected = [
  { url: `${API}/chapters/51`, title: "Capítulo 1" },
  { url: `${API}/chapters/52`, title: "Capítulo 2" },
];
const probe = { [`${API}/chapters/51`]: { id: 51, locked: false, is_vip: false, min_tier: "none", content: "<p>Hola.</p>" } };

test("skynovels: lists free published chapters in order (v1 API)", async (t) => {
  mockSite(t, { [`${API}/novels/935/chapters`]: chapters, ...probe });
  assert.deepEqual(await tocSkynovels("https://www.skynovels.net/novelas/935/demo-book"), expected);
});

test("skynovels: finds the book by name when the address has no id", async (t) => {
  mockSite(t, {
    [`${API}/novels?q=demo%20book&limit=10`]: { items: [{ id: 1, slug: "demo-book-two" }, { id: 935, slug: "demo-book" }] },
    [`${API}/novels/935/chapters`]: chapters,
    ...probe,
  });
  assert.deepEqual(await tocSkynovels("https://www.skynovels.net/novelas/demo-book"), expected);
});

test("skynovels: seal-withheld text fails honestly at the TOC", async (t) => {
  mockSite(t, {
    [`${API}/novels/935/chapters`]: chapters,
    [`${API}/chapters/51`]: { id: 51, locked: false, is_vip: false, min_tier: "none", content: null, withheld: "seal_required" },
  });
  await assert.rejects(
    tocSkynovels("https://www.skynovels.net/novelas/935/demo-book"),
    (e) => /anti-bot protection/.test(e.message) && e.blocked === true
  );
});

test("skynovels: a bare 403 from the API is the same honest blocked error", async (t) => {
  mockSite(t, {
    [`${API}/novels/935/chapters`]: () => new Response('{"message":"Forbidden"}', { status: 403 }),
  });
  await assert.rejects(
    tocSkynovels("https://www.skynovels.net/novelas/935/demo-book"),
    (e) => /anti-bot protection/.test(e.message) && e.blocked === true
  );
});

test("skynovels: returns chapter text, and nothing for a locked chapter", async (t) => {
  mockSite(t, {
    [`${API}/chapters/51`]: { locked: false, is_vip: false, min_tier: "none", content: "  <p>Hola mundo.</p> " },
    [`${API}/chapters/54`]: { locked: true, is_vip: false, min_tier: "none", content: "<p>Avance</p>" },
    [`${API}/chapters/53`]: { locked: false, is_vip: true, min_tier: "none", content: "<p>VIP</p>" },
  });
  assert.equal(await bodySkynovels(`${API}/chapters/51`), "<p>Hola mundo.</p>");
  assert.equal(await bodySkynovels(`${API}/chapters/54`), "");
  assert.equal(await bodySkynovels(`${API}/chapters/53`), "");
});

test("skynovels: keeps a prologue numbered 0 and skips entries without a number", async (t) => {
  mockSite(t, {
    [`${API}/novels/9/chapters`]: [
      { id: 2, number: 1, is_vip: false, min_tier: "none" },
      { id: 1, number: 0, is_vip: false, min_tier: "none" },
      { id: 3, number: null, is_vip: false, min_tier: "none" },
    ],
    [`${API}/chapters/1`]: { locked: false, is_vip: false, min_tier: "none", content: "<p>Prólogo.</p>" },
  });
  assert.deepEqual(await tocSkynovels("https://www.skynovels.net/novelas/9/demo"), [
    { url: `${API}/chapters/1`, title: "Capítulo 0" },
    { url: `${API}/chapters/2`, title: "Capítulo 1" },
  ]);
});

test("skynovels: search returns real hits and drops the fuzzy nonsense hit", async (t) => {
  const items = [
    { id: 112, title: "Maldito Renacer", slug: "maldito-renacer", alternative_titles: "Damn Reincarnation", writer: "Na", chapters_count: 677 },
    { id: 540, title: "Asesino de Inmortales", slug: "asesino-de-inmortales", alternative_titles: "", writer: "Ren Yuan", chapters_count: 100 },
  ];
  mockSite(t, {
    [`${API}/novels?q=maldito%20renacer&limit=20`]: { items },
    [`${API}/novels?q=zzzzqqqqxxxx&limit=20`]: { items: [items[1]] },
  });
  assert.deepEqual(await searchSkynovels("maldito renacer"), [{
    title: "Maldito Renacer (Spanish)",
    url: "https://www.skynovels.net/novelas/112/maldito-renacer",
    chapters: 677,
    author: "Na",
    language: "Spanish",
    source: "",
  }]);
  assert.deepEqual(await searchSkynovels("zzzzqqqqxxxx"), []);
  assert.deepEqual(await searchSkynovels("  "), []);
});
