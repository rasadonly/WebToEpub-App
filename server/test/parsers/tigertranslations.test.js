import test from "node:test";
import assert from "node:assert/strict";
import { tocTigerTranslations } from "../../src/parsers/tigertranslations.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.tigertranslations.org";

test("tigertranslations: keeps the series' chapter posts, sorted by number", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<nav><a href="/2020/01/01/teaser-7/">Teaser</a></nav><div class="entry-content">
      <a href="/2024/01/03/demo-chapter-10/">Chapter 10</a>
      <a href="/2024/01/01/demo-chapter-2/">Chapter 2</a>
      <a href="/2024/01/01/demo-chapter-2/">Chapter 2 (mirror)</a>
      <a href="/2024/01/02/demo-3/">The Harbour</a>
      <a href="/about/">About</a></div>`,
  });
  assert.deepEqual(await tocTigerTranslations(`${SITE}/demo/`), [
    { url: `${SITE}/2024/01/01/demo-chapter-2/`, title: "Chapter 2" },
    { url: `${SITE}/2024/01/02/demo-3/`, title: "The Harbour" },
    { url: `${SITE}/2024/01/03/demo-chapter-10/`, title: "Chapter 10" },
  ]);
});

test("tigertranslations: ignores other series linked after the content", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<div class="entry-content"><p><a href="/2024/01/01/demo-chapter-1/">Chapter 1</a></p></div><aside><a href="/2024/01/05/other-chapter-2/">Other Chapter 2</a></aside>`,
  });
  assert.deepEqual((await tocTigerTranslations(`${SITE}/demo/`)).map((i) => i.title), ["Chapter 1"]);
});

test("tigertranslations: still finds chapters listed outside the content element", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<div class="entry-content"><p>Synopsis</p></div><div><a href="/2024/01/01/demo-chapter-1/">Chapter 1</a></div>`,
  });
  assert.deepEqual((await tocTigerTranslations(`${SITE}/demo/`)).map((i) => i.title), ["Chapter 1"]);
});
