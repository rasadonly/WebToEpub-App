import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadingpia } from "../../src/parsers/readingpia.js";
import { mockSite, prose, textOf } from "./_harness.js";

const CHAPTER = "https://readingpia.me/demo/chapter-1";

test("readingpia: drops the hidden decoy blocks inside the chapter", async (t) => {
  mockSite(t, { [CHAPTER]: `<div>Site menu</div><div id="chapter-body">${prose("Story", 6)}<div style="display:none">Decoy one</div><p style="color:red; display: none;">Decoy two</p>${prose("More", 6)}</div>` });
  const text = textOf(await bodyReadingpia(CHAPTER));
  assert.match(text, /^Story line 1 .*Story line 6 .*More line 1 .*More line 6 /);
  assert.doesNotMatch(text, /Site menu|Decoy/);
});

test("readingpia: finds the text when the chapter container is renamed", async (t) => {
  mockSite(t, { [CHAPTER]: `<nav>Site menu</nav><div class="renamed">${prose("Plain")}</div>` });
  const text = textOf(await bodyReadingpia(CHAPTER));
  assert.match(text, /^Plain line 1 .*Plain line 12 /);
  assert.doesNotMatch(text, /Site menu/);
});
