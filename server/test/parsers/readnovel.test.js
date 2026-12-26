import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadNovel, readnovelMeta, tocReadNovel } from "../../src/parsers/readnovel.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://readnovel.example.com";
const BOOK = `${SITE}/novel12-demo-book`;
const chapter = (n) => `${BOOK}/chapter${100 + n}-chapter-${n}-part.html`;
const link = (n, title) => `<a href="${new URL(chapter(n)).pathname}">${title}</a>`;

test("readnovel: follows the next links to fill in the middle of the list", async (t) => {
  mockSite(t, {
    [`${BOOK}.html`]: `${link(4, "End")}${link(1, "Start")}<a href="/novel13-other/chapter9-chapter-9-x.html">Other book</a>`,
    [chapter(1)]: `<a id="next_chap" href="${chapter(2)}">Next</a>`,
    [chapter(2)]: `<a id="next_chap" href="${chapter(3)}">Next</a>`,
    [chapter(3)]: `<a id="next_chap" href="${chapter(4)}">Next</a>`,
    [chapter(4)]: `<p>Last</p>`,
  });
  const items = await tocReadNovel(`${BOOK}.html`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [chapter(1), "Start"], [chapter(2), "Chapter 2"], [chapter(3), "Chapter 3"], [chapter(4), "End"],
  ]);
});

test("readnovel: reads the paragraphs, keeps them escaped, and drops the rest", async (t) => {
  mockSite(t, { [chapter(1)]: `<nav>Site menu</nav><div class="chapter-content"><div>Advert</div><p>Salt &amp; stone &lt;here&gt;</p><p> </p><p>Second</p></div>` });
  const html = await bodyReadNovel(chapter(1));
  assert.equal(html, "<p>Salt &amp; stone &lt;here&gt;</p><p>Second</p>");
});

test("readnovel: a page without chapter text is an error", async (t) => {
  mockSite(t, { [chapter(1)]: "<p>Please log in</p>" });
  await assert.rejects(bodyReadNovel(chapter(1)), /no readable content/);
});

test("readnovel: book details lose the site name", async (t) => {
  mockSite(t, { [`${BOOK}.html`]: `<html><head><title>Demo Book - Read Novel</title><meta name="description" content="Tea &amp; maps"></head><body><a itemprop="author">A. Writer</a></body></html>` });
  assert.deepEqual(await readnovelMeta(`${BOOK}.html`), {
    title: "Demo Book", author: "A. Writer", cover: `${SITE}/files/novel/demo-book.jpg`, description: "Tea & maps",
  });
});

test("readnovel: non-breaking spaces still separate words", async (t) => {
  mockSite(t, { [chapter(1)]: '<div class="chapter-content"><p>Two&nbsp;words, zero\u200cwidth</p></div>' });
  assert.equal(await bodyReadNovel(chapter(1)), "<p>Two words, zerowidth</p>");
});

test("readnovel: a gap that cannot be followed is an error, not a short book", async (t) => {
  mockSite(t, { [`${BOOK}.html`]: `${link(5, "End")}${link(1, "Start")}`, [chapter(1)]: `<a id="next_chap" href="${chapter(2)}">Next</a>` });
  await assert.rejects(tocReadNovel(`${BOOK}.html`), /^Error: Incomplete chapter list: .*please try again$/);
});

test("readnovel: running out of time inside a gap is an error, not a short book", async (t) => {
  mockSite(t, {
    [`${BOOK}.html`]: `${link(5, "End")}${link(1, "Start")}`,
    [chapter(1)]: () => {
      const late = Date.now() + 60_000;
      t.mock.method(Date, "now", () => late);
      return `<a id="next_chap" href="${chapter(2)}">Next</a>`;
    },
    [chapter(2)]: "<p>Last</p>",
  });
  await assert.rejects(tocReadNovel(`${BOOK}.html`), /Incomplete chapter list: this book is too long/);
});

test("readnovel: a first chapter without a name still starts the walk, which skips listed chapters", async (t) => {
  const first = `${BOOK}/chapter0-chapter-1.html`;
  const requests = mockSite(t, {
    [`${BOOK}.html`]: `${link(4, "End")}<a href="${new URL(first).pathname}">Start</a>${link(2, "Two")}`,
    [chapter(2)]: `<a id="next_chap" href="${chapter(3)}">Next</a>`,
    [chapter(4)]: "<p>Last</p>",
  });
  const items = await tocReadNovel(`${BOOK}.html`);
  assert.deepEqual(items.map((i) => i.url), [first, chapter(2), chapter(3), chapter(4)]);
  assert.deepEqual(requests.map((r) => r.url), [`${BOOK}.html`, chapter(2), chapter(4)]);
});
