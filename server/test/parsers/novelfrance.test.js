import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelFrance } from "../../src/parsers/novelfrance.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novelfrance.fr";
const api = (skip, take = 100) => `${SITE}/api/chapters/demo?skip=${skip}&take=${take}`;
const row = (n, extra = {}) => ({ chapterNumber: n, title: `Titre ${n}`, slug: `chapitre-${n}`, isPremium: false, ...extra });
const chapter = (n) => ({ url: `${SITE}/novel/demo/chapitre-${n}`, title: `Chapter ${n}: Titre ${n}` });

test("novelfrance: walks the API pages and leaves out premium chapters", async (t) => {
  mockSite(t, {
    [api(0)]: { total: 4, hasMore: true, chapters: [row(2), row(1)] },
    [api(2)]: { total: 4, hasMore: false, chapters: [row(3, { title: "" }), row(4, { isPremium: true })] },
    [api(0, 20)]: { chapters: [row(4, { isPremium: true })] },
  });
  assert.deepEqual(await tocNovelFrance(`${SITE}/novel/demo`), [
    chapter(1), chapter(2), { url: `${SITE}/novel/demo/chapitre-3`, title: "Chapter 3" },
  ]);
});

test("novelfrance: picks up last chapters that the paging missed", async (t) => {
  mockSite(t, {
    [api(0)]: { total: 12, hasMore: false, chapters: Array.from({ length: 11 }, (_, i) => row(i + 1)) },
    [api(2, 20)]: { chapters: [row(11), row(12)] },
  });
  assert.deepEqual(await tocNovelFrance(`${SITE}/novel/demo`), Array.from({ length: 12 }, (_, i) => chapter(i + 1)));
});

test("novelfrance: reports a wrong address and a book with no free chapters", async (t) => {
  mockSite(t, { [api(0)]: { hasMore: false, chapters: [row(1, { isPremium: true })] } });
  await assert.rejects(tocNovelFrance(`${SITE}/about`), /no novel slug/);
  await assert.rejects(tocNovelFrance(`${SITE}/novel/demo`), /no chapters found/);
});

test("novelfrance: keeps a chapter 0, and leaves out rows without a number", async (t) => {
  mockSite(t, { [api(0)]: { total: 2, hasMore: false, chapters: [row(1), row(0), row(null)] } });
  assert.deepEqual(await tocNovelFrance(`${SITE}/novel/demo`), [chapter(0), chapter(1)]);
});

test("novelfrance: a list page that cannot be loaded is an error, not a shorter book", async (t) => {
  mockSite(t, { [api(0)]: { total: 9, hasMore: true, chapters: [row(1)] } });
  await assert.rejects(tocNovelFrance(`${SITE}/novel/demo`), /Incomplete chapter list/);
  mockSite(t, { [api(0)]: { total: 9, hasMore: false, chapters: [row(1)] } });
  await assert.rejects(tocNovelFrance(`${SITE}/novel/demo`), /Incomplete chapter list/);
});

test("novelfrance: large books page from skip=100 without an empty tail page", async (t) => {
  const page = (from, count) => Array.from({ length: count }, (_, i) => row(from + i));
  mockSite(t, {
    [api(0)]: { total: 250, hasMore: true, chapters: page(0, 100) },
    [api(100)]: { total: 250, hasMore: true, chapters: page(100, 100) },
    [api(200)]: { total: 250, hasMore: false, chapters: page(200, 50) },
  });
  const items = await tocNovelFrance(`${SITE}/novel/demo`);
  assert.equal(items.length, 250);
  assert.equal(items[100].url, `${SITE}/novel/demo/chapitre-100`);
  assert.equal(items.at(-1).url, `${SITE}/novel/demo/chapitre-249`);
});
