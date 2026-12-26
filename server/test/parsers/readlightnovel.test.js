import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadLightNovel, tocReadLightNovel } from "../../src/parsers/readlightnovel.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.readlightnovel.me";
const BOOK = `${SITE}/demo`;
const expected = [{ url: `${BOOK}/chapter-1`, title: "One" }, { url: `${BOOK}/chapter-2`, title: "Two" }];

test("readlightnovel: reads the chapter list from the site's own request", async (t) => {
  mockSite(t, {
    [BOOK]: `<div data-novel-id="31"></div>`,
    [`${SITE}/ajax/chapters/?novel_id=31`]: `<a href="/login">Log in</a><a href="/demo/chapter-1">One</a><a href="/demo/chapter-2">Two</a>`,
  });
  assert.deepEqual(await tocReadLightNovel(BOOK), expected);
});

test("readlightnovel: falls back to the list on the page", async (t) => {
  mockSite(t, {
    [BOOK]: `<div data-novel-id="31"></div><a href="/other/chapter-1">Other book</a><ul class="chapter-list"><a href="/demo/chapter-1">One</a><a href="/demo/chapter-2">Two</a><a href="/demo/chapter-1">One</a></ul>`,
  });
  assert.deepEqual(await tocReadLightNovel(BOOK), expected);
});

test("readlightnovel: reads only the chapter text", async (t) => {
  mockSite(t, { [`${BOOK}/chapter-1`]: `<nav>Site menu</nav><div class="chapter-content">${prose("Story")}<div class="ads">Advert</div><p style="display:none">Decoy</p></div>` });
  const text = textOf(await bodyReadLightNovel(`${BOOK}/chapter-1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|Advert|Decoy/);
});
