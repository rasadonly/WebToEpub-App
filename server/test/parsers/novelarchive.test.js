import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelArchive, novelarchiveMeta, tocNovelArchive } from "../../src/parsers/novelarchive.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novelarchive.st";
const NOVEL = `${SITE}/novel?id=abc123`;
const chapter = (n) => `${SITE}/reader?novel=abc123&chapter=${n}`;

test("novelarchive: builds every chapter from the total on the novel page", async (t) => {
  mockSite(t, {
    [NOVEL]: `<title>Demo Book | Novel Archive</title><a href="/about">About</a><a href="/reader?novel=abc123&chapter=1">Start Reading</a><span id="novel-total-chapters"> 3 </span>`,
  });
  const items = await tocNovelArchive(chapter(2)); // a chapter address works too
  assert.deepEqual(items.map((i) => [i.url, i.title]), [[chapter(1), "Chapter 1"], [chapter(2), "Chapter 2"], [chapter(3), "Chapter 3"]]);
  assert.equal((await novelarchiveMeta(NOVEL)).title, "Demo Book");
});

test("novelarchive: uses the latest chapter link when there is no total", async (t) => {
  mockSite(t, { [NOVEL]: `<a href="/reader?novel=abc123&chapter=2">Read Latest</a>` });
  assert.deepEqual((await tocNovelArchive(NOVEL)).map((i) => i.url), [chapter(1), chapter(2)]);
});

test("novelarchive: keeps only the article paragraphs, safely escaped", async (t) => {
  mockSite(t, {
    [chapter(1)]: `<p>Site menu</p><article id="reader-article"><button>Font size</button><p>Salt &amp; &lt;pepper&gt;</p><p>\u200B</p><p>The end.</p></article>`,
  });
  assert.equal(await bodyNovelArchive(chapter(1)), "<p>Salt &amp; &lt;pepper&gt;</p><p>The end.</p>");
});

test("novelarchive: an empty chapter is an error", async (t) => {
  mockSite(t, { [chapter(1)]: `<p>Site menu</p><article id="reader-article"></article>` });
  await assert.rejects(bodyNovelArchive(chapter(1)), /no readable content/);
});

test("novelarchive: chapter links of other novels do not add chapters", async (t) => {
  mockSite(t, {
    [NOVEL]: `<span id="novel-total-chapters">2</span><a href="/reader?novel=abc123&amp;chapter=3">Read Latest</a><a href="/reader?novel=zzz999&amp;chapter=9">Recommended</a>`,
  });
  assert.deepEqual((await tocNovelArchive(NOVEL)).map((i) => i.url), [chapter(1), chapter(2), chapter(3)]);
});
