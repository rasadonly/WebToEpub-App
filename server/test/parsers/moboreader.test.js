import test from "node:test";
import assert from "node:assert/strict";
import { bodyMoboreader, tocMoboreader } from "../../src/parsers/moboreader.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.moboreader.com";
const BOOK = `${SITE}/bookDetail/55/demo`;
const CHAPTER = `${SITE}/readBook/55/901/demo`;

test("moboreader: lists this book's chapters by number", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/readBook/55/902/demo">Chapter 2 Rain</a><a href="/readBook/55/901/demo">Chapter 1 Sun</a><a href="/readBook/55/902/demo">Chapter 2</a><a href="/readBook/66/800/other">Chapter 3 Other book</a><a href="/bookDetail/55/demo">Details</a>` });
  assert.deepEqual(await tocMoboreader(BOOK), [
    { url: CHAPTER, title: "Chapter 1 Sun" },
    { url: `${SITE}/readBook/55/902/demo`, title: "Chapter 2 Rain" },
  ]);
});

test("moboreader: rejects addresses without a book and books without chapters", async (t) => {
  mockSite(t, { [BOOK]: "<p>Coming soon</p>" });
  await assert.rejects(tocMoboreader(`${SITE}/about`), /no book id/);
  await assert.rejects(tocMoboreader(BOOK), /no chapters found/);
});

test("moboreader: a free chapter that mentions coins is still readable", async (t) => {
  mockSite(t, { [CHAPTER]: `<div>unlock with coins</div><div class="chapter-content">${prose("Story")}</div>` });
  const text = textOf(await bodyMoboreader(CHAPTER));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /coins/);
});

test("moboreader: a locked chapter is an error, not its teaser", async (t) => {
  const teaser = `<p>An invented teaser that is long enough to look like a chapter.</p>`;
  mockSite(t, {
    [`${CHAPTER}/a`]: `<div class="chapter-content">${teaser}</div><div class="lock-content"></div>`,
    [`${CHAPTER}/b`]: `<div class="chapter-content lock-chapter">${teaser}</div>`,
  });
  for (const page of ["a", "b"]) await assert.rejects(bodyMoboreader(`${CHAPTER}/${page}`), (e) => e.lockedChapter === true);
});

test("moboreader: buttons and unnumbered links never displace a numbered chapter", async (t) => {
  const link = (id, text) => `<a href="/readBook/55/${id}/demo">${text}</a>`;
  mockSite(t, { [BOOK]: link(901, "Read Now") + link(999, "Continue Reading") + link(903, "Chapter 3 Last") + link(900, "Prologue") + link(901, "Chapter 1 Sun") + link(902, "Chapter 2 Rain") + link(902, "Rain") });
  const items = await tocMoboreader(BOOK);
  assert.deepEqual(items.map((i) => [i.url.split("/")[5], i.title]), [["900", "Prologue"], ["901", "Chapter 1 Sun"], ["902", "Chapter 2 Rain"], ["903", "Chapter 3 Last"]]);
});
