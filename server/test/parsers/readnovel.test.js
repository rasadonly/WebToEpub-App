import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadNovel, readnovelMeta, tocReadNovel } from "../../src/parsers/readnovel.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://readnovel.example.com";
const BOOK = `${SITE}/novel12-demo-book`;
const chapter = (n) => `${BOOK}/chapter${100 + n}-chapter-${n}-part.html`;
const link = (n, title) => `<li><a href="${new URL(chapter(n)).pathname}">${title}</a></li>`;
const list = (...links) => `<ul class="list-chapter">${links.join("")}</ul>`;
const pager = (last) => `<ul class="pagination pagination-chap"><li><a href="/novel12-demo-book.html?p=2">2</a></li><li><a href="/novel12-demo-book.html?p=${last}">Last</a></li></ul>`;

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

test("readnovel: joins every list page in the site's order, without buttons or other books", async (t) => {
  const newest = list(link(5, "Five"));
  const requests = mockSite(t, {
    [`${BOOK}.html`]: `<a href="/novel12-demo-book/chapter101-demo-book.html"><button>Reading</button></a>${newest}${list(link(1, "One"), link(2, " Two "))}${pager(3)}
      ${list('<li><a href="/novel13-other/chapter9-chapter-9-x.html">Other book</a></li>')}`,
    [`${BOOK}.html?p=2`]: newest + list(link(3, "Three"), link(4, "")),
    [`${BOOK}.html?p=3`]: newest + list(link(5, "Five")),
  });
  const items = await tocReadNovel(`${BOOK}.html`);
  assert.deepEqual(items, ["One", "Two", "Three", "Chapter 4", "Five"].map((title, i) => ({ url: chapter(i + 1), title })));
  assert.equal(requests.length, 3);
});

test("readnovel: emits opening chapters for the live reader before later pages", async (t) => {
  const newest = list(link(5, "Five"));
  mockSite(t, {
    [`${BOOK}.html`]: newest + list(link(1, "One"), link(2, "Two")) + pager(3),
    [`${BOOK}.html?p=2`]: newest + list(link(3, "Three"), link(4, "Four")),
    [`${BOOK}.html?p=3`]: newest,
  });
  const batches = [];
  const items = await tocReadNovel(`${BOOK}.html`, { emit: (batch) => batches.push(batch.map((i) => i.title)) });
  assert.deepEqual(batches[0], ["One", "Two"]);
  assert.deepEqual(items.map((i) => i.title), ["One", "Two", "Three", "Four", "Five"]);
});

test("readnovel: keeps chapters whose name has no number, or repeats one", async (t) => {
  const urls = ["chapter0-prologue", "chapter1-chapter-1-a", "chapter2-chapter-1-b"].map((p) => `${BOOK}/${p}.html`);
  mockSite(t, { [`${BOOK}.html`]: list(...urls.toReversed().map((u) => `<li><a href="${new URL(u).pathname}">X</a></li>`)) });
  assert.deepEqual((await tocReadNovel(`${BOOK}.html`)).map((i) => i.url), urls);
});

test("readnovel: a list page that is missing or has no chapters is an error, not a short book", async (t) => {
  const first = list(link(1, "One")) + pager(2);
  mockSite(t, { [`${BOOK}.html`]: first });
  await assert.rejects(tocReadNovel(`${BOOK}.html`), /^Error: Incomplete chapter list: .*please try again$/);
  mockSite(t, { [`${BOOK}.html`]: first, [`${BOOK}.html?p=2`]: "<p>Please wait</p>" });
  await assert.rejects(tocReadNovel(`${BOOK}.html`), /Incomplete chapter list/);
});

test("readnovel: a book page without chapters is an error", async (t) => {
  mockSite(t, { [`${BOOK}.html`]: "<p>Nothing here</p>" });
  await assert.rejects(tocReadNovel(`${BOOK}.html`), /no chapters found/);
});
