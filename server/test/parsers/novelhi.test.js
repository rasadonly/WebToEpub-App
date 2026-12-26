import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelHi, rot13, tocNovelHi } from "../../src/parsers/novelhi.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://novelhi.com";

test("novelhi: reads the chapter list from the archive endpoint", async (t) => {
  mockSite(t, {
    [`${SITE}/s/Demo`]: `<div data-novel-id="77"></div>`,
    [`${SITE}/ajax/chapter-archive?novelId=77`]: `<a href="/s/Demo/1">Chapter 1</a><a href="/s/Demo/2">Chapter 2</a>`,
  });
  const items = await tocNovelHi(`${SITE}/s/Demo`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [[`${SITE}/s/Demo/1`, "Chapter 1"], [`${SITE}/s/Demo/2`, "Chapter 2"]]);
});

test("novelhi: decodes the protected chapter text using the page's token", async (t) => {
  mockSite(t, {
    [`${SITE}/s/Demo/1`]: `<input id="chapterContentPath" value="/content/1"><input id="chapterContentToken" value="a b">`,
    [`${SITE}/content/1?token=a%20b`]: { data: { content: rot13("Hidden story") } },
  });
  assert.equal(textOf(await bodyNovelHi(`${SITE}/s/Demo/1`)), "Hidden story");
});

test("novelhi: falls back to the page text when there is no token", async (t) => {
  mockSite(t, { [`${SITE}/s/Demo/2`]: `<main>Menu<div id="chapter-content">${prose("Plain")}</div></main>` });
  assert.match(textOf(await bodyNovelHi(`${SITE}/s/Demo/2`)), /^Plain line 1 /);
});
