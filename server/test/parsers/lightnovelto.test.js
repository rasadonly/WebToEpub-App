import test from "node:test";
import assert from "node:assert/strict";
import { bodyLightNovelTo, tocLightNovelTo } from "../../src/parsers/lightnovelto.js";
import { mockSite, prose, textOf } from "./_harness.js";

const NOVEL = "https://lightnovel.to/novel/demo-book";
const API = "https://lightnovel.to/api/novel-chapters?slug=demo-book";

test("lightnovelto: reads the full list from the chapters API", async (t) => {
  mockSite(t, {
    [API]: { chapters: [{ slug: "c1", number: 1, title: "Arrival" }, { number: 2, title: "No page yet" }, { slug: "c3", number: 3 }] },
  });
  const items = await tocLightNovelTo(`${NOVEL}/c3`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [[`${NOVEL}/c1`, "Arrival"], [`${NOVEL}/c3`, "Chapter 3"]]);
});

test("lightnovelto: an empty list is an error", async (t) => {
  mockSite(t, { [API]: { chapters: [] } });
  await assert.rejects(tocLightNovelTo(NOVEL), /no chapters found/);
});

test("lightnovelto: reads only the chapter text", async (t) => {
  mockSite(t, {
    [`${NOVEL}/c1`]: `<main>Site menu<div class="ln-prose">${prose("Story")}<script>track()</script></div></main>`,
    [`${NOVEL}/c3`]: `<main>Site menu<div class="ln-prose"></div></main>`,
  });
  const text = textOf(await bodyLightNovelTo(`${NOVEL}/c1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|track/);
  await assert.rejects(bodyLightNovelTo(`${NOVEL}/c3`), /no readable content/);
});
