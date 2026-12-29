import test from "node:test";
import assert from "node:assert/strict";
import { bodyFuckNovelpia, fuckNovelpiaChapters } from "../../src/parsers/fucknovelpia.js";
import { extractChapterFromHtml } from "../../src/fetch/generic.js";
import { textOf } from "./_harness.js";

const TOC = "https://fucknovelpia.com/novel/demo-book";
const HASH = "22f7bfda33ee7e4169480e3fa94429de43d61039";

test("fucknovelpia: TOC dedupes chapter.php anchors, sorted, download link excluded", () => {
  const html = `<html><body>
    <a href="/chapter.php?hash=${HASH}&amp;ch=0001">Start reading · Chapter 1</a>
    <a href="/chapter.php?hash=${HASH}&amp;ch=0003">Latest · Chapter 3</a>
    <a href="/download.php?slug=demo-book&amp;token=x">Download EPUB</a>
    <a href="/chapter.php?hash=${HASH}&amp;ch=0001">Chapter 1 ›</a>
    <a href="/chapter.php?hash=${HASH}&amp;ch=0002">Chapter 2 ›</a>
    <a href="/chapter.php?hash=${HASH}&amp;ch=0003">Chapter 3 ›</a>
  </body></html>`;
  assert.deepEqual(fuckNovelpiaChapters(html, TOC), [
    { url: `https://fucknovelpia.com/chapter.php?hash=${HASH}&ch=0001`, title: "Chapter 1" },
    { url: `https://fucknovelpia.com/chapter.php?hash=${HASH}&ch=0002`, title: "Chapter 2" },
    { url: `https://fucknovelpia.com/chapter.php?hash=${HASH}&ch=0003`, title: "Chapter 3" },
  ]);
});

test("fucknovelpia: chapter prose extracts from #reader only", () => {
  const story = "The invented veteran walked along the invented road until the invented lamps were lit, and then he rested for a while beside the river.";
  const html = `<html><body><nav>Home Search Login</nav>
    <div class="reader" id="reader"><h2 class="chapter-title">Chapter 2</h2><p>${story}</p><p>${story}</p></div>
    <div id="r-settings">Reading settings Theme Text size</div></body></html>`;
  const out = extractChapterFromHtml(html, `https://fucknovelpia.com/chapter.php?hash=${HASH}&ch=0002`, "fucknovelpia", "#reader");
  assert.match(textOf(out), /invented veteran/);
  assert.doesNotMatch(textOf(out), /Reading settings/);
});

test("fucknovelpia: chapter body fails fast with the honest anti-ripper error", async () => {
  const url = `https://fucknovelpia.com/chapter.php?hash=${HASH}&ch=0040`;
  await assert.rejects(bodyFuckNovelpia(url), /blocks automated chapter extraction/);
});
