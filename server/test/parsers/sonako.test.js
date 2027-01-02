import test from "node:test";
import assert from "node:assert/strict";
import { bodySonako, tocSonako } from "../../src/parsers/sonako.js";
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

test("sonako: a series named like a wiki section keeps its chapters", async (t) => {
  const title = "Special A Tập 1 Chương 1";
  mockSite(t, {
    [`${SITE}/api.php?action=parse&page=Special%20A&prop=wikitext&format=json`]: { parse: { wikitext: { "*": `[[Special:Random]] [[User talk:Special A]] [[${title}]]` } } },
    [`${SITE}/api.php?action=query&titles=${encodeURIComponent(title)}&format=json`]: { query: { pages: { 1: { title } } } },
  });
  assert.deepEqual((await tocSonako(`${SITE}/vi/wiki/Special_A`)).map((i) => i.title), [title]);
});

test("sonako: chapter body comes from the API, not the CF-walled HTML page", async (t) => {
  const page = "Demo Tale Tập 1 Chương 1";
  const requests = mockSite(t, {
    [`${SITE}/api.php?action=parse&page=${encodeURIComponent(page)}&prop=text&format=json&disabletoc=1`]: {
      parse: { text: { "*": `<div class="mw-content-ltr mw-parser-output"><span class="editsection">edit</span><p>First line of the chapter.</p><p><img data-src="//static.example/pic.jpg"></p><table class="navbox"><tr><td>Nav</td></tr></table></div>` } },
    },
  });
  const html = await bodySonako(`${SITE}/vi/wiki/Demo_Tale_Tập_1_Chương_1`);
  assert.match(html, /First line of the chapter/);
  assert.match(html, /src="https:\/\/static\.example\/pic\.jpg"/);
  assert.doesNotMatch(html, /editsection|Nav/);
  assert.ok(requests.every((r) => r.url.includes("/api.php?")));
});

test("sonako: a missing chapter page is a 404, not empty text", async (t) => {
  mockSite(t, {
    [`${SITE}/api.php?action=parse&page=Gone&prop=text&format=json&disabletoc=1`]: {
      error: { code: "missingtitle", info: "The page you specified doesn't exist." },
    },
  });
  await assert.rejects(bodySonako(`${SITE}/vi/wiki/Gone`), (e) => e.status === 404);
});
