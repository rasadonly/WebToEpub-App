import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelPing, novelPingSlug, tocNovelPing } from "../../src/parsers/novelping.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://novelping.com";
const BOOK = `${SITE}/book/demo`;
const ARCHIVE = `${SITE}/ajax/chapter-archive?novelId=demo`;

test("novelping: reads the archive in chapter order, including proxied links", async (t) => {
  mockSite(t, {
    [ARCHIVE]: `<template><a href="/book/demo/chapter-2-dusk" title="Chapter 2: Dusk"><span>2</span></a>
      <a href="https://proxy.example/api/proxy?url=${encodeURIComponent(`${BOOK}/chapter-1-dawn`)}" title="Chapter 1: Dawn"></a>
      <a href="/book/demo/chapter-2-dusk" title="Again"></a><a href="/book/demo/chapter-10"></a>
      <a href="/book/other/chapter-3-x" title="Other book"></a><a href="/login">Login</a></template>`,
  });
  assert.deepEqual((await tocNovelPing(BOOK)).map((i) => [i.url, i.title]), [
    [`${BOOK}/chapter-1-dawn`, "Chapter 1: Dawn"], [`${BOOK}/chapter-2-dusk`, "Chapter 2: Dusk"], [`${BOOK}/chapter-10`, "Chapter 10"],
  ]);
});

test("novelping: reports a missing book slug or an empty archive", async (t) => {
  mockSite(t, { [ARCHIVE]: "<p>None</p>" });
  assert.equal(novelPingSlug(`${BOOK}/chapter-1?x=1`), "demo");
  await assert.rejects(tocNovelPing(`${SITE}/genres`), /could not read the book slug/);
  await assert.rejects(tocNovelPing(BOOK), /no chapters found/);
});

test("novelping: reads only the chapter text", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapter-1`]: `<nav>Site menu</nav><div class="chr-c">${prose("Story")}<div class="ads">Advert</div><p style="display: none">Hidden decoy</p></div>`,
    [`${BOOK}/chapter-2`]: `<div class="chr-c"><p>Soon</p></div>`,
  });
  const text = textOf(await bodyNovelPing(`${BOOK}/chapter-1`));
  assert.match(text, /^Story line 1 .*Story line 12 .*testing\.$/);
  assert.doesNotMatch(text, /Site menu|Advert|Hidden/);
  await assert.rejects(bodyNovelPing(`${BOOK}/chapter-2`), /no readable content/);
});

test("novelping: decodes symbols in titles", async (t) => {
  mockSite(t, { [ARCHIVE]: `<a href="/book/demo/chapter-1" title="King&#039;s &amp; Co"></a>` });
  assert.deepEqual((await tocNovelPing(BOOK)).map((i) => i.title), ["King's & Co"]);
});

test("novelping: keeps chapters that are named by volume, or by name only", async (t) => {
  const names = ["vol1-chapter1-briefing", "vol1-chapter2-camp", "vol1-interlude", "vol2-chapter1-dawn", "chapter-69-dusk"];
  mockSite(t, { [ARCHIVE]: `<template>${names.map((n) => `<a href="/book/demo/${n}" title="${n}"></a>`).join("")}</template>` });
  assert.deepEqual((await tocNovelPing(BOOK)).map((i) => i.title), names);
});
