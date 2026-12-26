import test from "node:test";
import assert from "node:assert/strict";
import { tocFanfictionsFr } from "../../src/parsers/fanfictionsfr.js";
import { mockSite } from "./_harness.js";

const STORY = "https://www.fanfictions.fr/fanfictions/demo-fandom/12_demo";

test("fanfictionsfr: finds the chapter list from any page of the story", async (t) => {
  mockSite(t, {
    [`${STORY}/chapters.html`]: `<a href="/fanfictions/demo-fandom/12_demo/101_un/lire.html">Un</a><a href="/fanfictions/demo-fandom/12_demo/102_deux/lire.html"></a>
      <a href="/fanfictions/demo-fandom/12_demo/101_un/lire.html">Lire</a><a href="/fanfictions/demo-fandom/12_demo/reviews.html">Avis</a>`,
  });
  const expected = [
    { url: `${STORY}/101_un/lire.html`, title: "Un" },
    { url: `${STORY}/102_deux/lire.html`, title: "Chapter 2" },
  ];
  assert.deepEqual(await tocFanfictionsFr(`${STORY}/101_un/lire.html#top`), expected);
  assert.deepEqual(await tocFanfictionsFr(`${STORY}/chapters.html`), expected);
});

test("fanfictionsfr: reports a wrong address and an empty list", async (t) => {
  mockSite(t, { [`${STORY}/chapters.html`]: `<a href="/">Accueil</a>` });
  await assert.rejects(tocFanfictionsFr("https://www.fanfictions.fr/membres"), /no story id/);
  await assert.rejects(tocFanfictionsFr(STORY), /no chapters found/);
});
