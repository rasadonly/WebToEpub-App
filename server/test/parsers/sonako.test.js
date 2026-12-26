import test from "node:test";
import assert from "node:assert/strict";
import { tocSonako } from "../../src/parsers/sonako.js";
import { mockSite } from "./_harness.js";

const SITE = "https://sonako.fandom.com";
const wikitext = `[[Category:Novels]] [[Demo Tale]] [[Demo Tale Tập 2 Chương 1|Two]] [[Demo Tale:Tập 1 Mở đầu]] [[Demo_Tale Tập 1 Chương 1]]
  [[Demo Tale Tập 1 Chương 1|again]] [[Demo Tale Tập 1]] [[Demo Tale Tập 1 Minh họa]] [[Demo Tale Tập 3 Chương 1]] [[Another Tale Tập 1 Chương 1]]`;

test("sonako: keeps the series' existing chapter pages, ordered by volume", async (t) => {
  const kept = ["Demo Tale Tập 2 Chương 1", "Demo Tale:Tập 1 Mở đầu", "Demo Tale Tập 1 Chương 1"];
  const missing = "Demo Tale Tập 3 Chương 1";
  mockSite(t, {
    [`${SITE}/api.php?action=parse&page=Demo%20Tale&prop=wikitext&format=json`]: { parse: { wikitext: { "*": wikitext } } },
    [`${SITE}/api.php?action=query&titles=${[...kept, missing].map(encodeURIComponent).join("%7C")}&format=json`]: {
      query: { pages: { 1: { title: kept[0] }, 2: { title: kept[1] }, 3: { title: kept[2] }, "-1": { title: missing, missing: "" } } },
    },
  });
  const items = await tocSonako(`${SITE}/vi/wiki/Demo_Tale`);
  assert.deepEqual(items.map((i) => i.title), [kept[1], kept[2], kept[0]]);
  assert.deepEqual(items.map((i) => decodeURIComponent(i.url)), [
    `${SITE}/vi/wiki/Demo_Tale:Tập_1_Mở_đầu`, `${SITE}/vi/wiki/Demo_Tale_Tập_1_Chương_1`, `${SITE}/vi/wiki/Demo_Tale_Tập_2_Chương_1`,
  ]);
});

test("sonako: an address without a wiki page returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocSonako(`${SITE}/`), []);
  assert.equal(requests.length, 0);
});
