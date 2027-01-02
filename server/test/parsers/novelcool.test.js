import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelCool, tocNovelCool } from "../../src/parsers/novelcool.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.novelcool.com";
const BOOK = `${SITE}/novel/Demo.html`;
const chapter = (n) => `${SITE}/chapter/Demo-Chapter-${n}/${100 + n}.html`;
const ad = (title) => `<div class="chp-item"><a href="https://ads.example.com/go/1" title="${title}">x</a></div>`;

test("novelcool: turns the newest-first list into reading order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/chapter/Other/9.html">Other book</a><div class="chp-item"><a href="/chapter/Demo-Chapter-2/102.html" title="Two">x</a></div>
      <div class="chp-item"><a href="/chapter/Demo-Chapter-1/101.html"><span class="chapter-item-title">One</span><span>Jan 1</span></a></div>`,
  });
  assert.deepEqual(await tocNovelCool(`${BOOK}?from=home`), [{ url: chapter(1), title: "One" }, { url: chapter(2), title: "Two" }]);
});

test("novelcool: advert-wrapped list reads the latest chapter's catalogue in one fetch", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `<a href="${chapter(3)}">Latest</a>${ad("Demo Chapter 3")}${ad("Demo Chapter 2")}${ad("Demo Chapter 1")}`,
    [chapter(3)]: `<div class="chp-catalogue-m">
      <a href="${chapter(3)}" title="Demo Chapter 3">3</a>
      <a href="${chapter(2)}" title="Demo Chapter 2">2</a>
      <a href="${chapter(1)}" title="Demo Chapter 1">1</a></div>
      <script>var pre_page = "${chapter(2)}";</script>`,
  });
  assert.deepEqual(await tocNovelCool(BOOK), [
    { url: chapter(1), title: "Demo Chapter 1" },
    { url: chapter(2), title: "Demo Chapter 2" },
    { url: chapter(3), title: "Demo Chapter 3" },
  ]);
  // Book page + latest chapter only — no pre_page chain walk.
  assert.equal(requests.filter((r) => r.url.includes("/chapter/")).length, 1);
});

test("novelcool: walks back from the latest chapter when there is no catalogue", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="${chapter(3)}">Latest</a>${ad("Three")}${ad("Two")}${ad("One")}`,
    [chapter(3)]: `<script>var pre_page = "${chapter(2)}";</script>`,
    [chapter(2)]: `<script>var pre_page = "${chapter(1)}";</script>`,
    [chapter(1)]: `<script>var pre_page = "";</script>`,
  });
  assert.deepEqual(await tocNovelCool(BOOK), [
    { url: chapter(1), title: "One" }, { url: chapter(2), title: "Two" }, { url: chapter(3), title: "Three" },
  ]);
});

test("novelcool: a chain that ends short of the book page count is incomplete, not a short book", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="${chapter(3)}">Latest</a>${ad("Three")}${ad("Two")}${ad("One")}`,
    [chapter(3)]: `<script>var pre_page = "${chapter(2)}";</script>`,
    [chapter(2)]: `<script>var pre_page = "";</script>`,
  });
  await assert.rejects(tocNovelCool(BOOK), /^Error: Incomplete chapter list: only 2 of 3 chapters/);
});

test("novelcool: joins the pages of a chapter and stops before the next one", async (t) => {
  const page = (word, next) => `<nav>Site menu</nav><div class="chapter-reading-section">${prose(word)}</div><script>var next_page = "${next}";</script>`;
  const second = chapter(1).replace(".html", "-2.html");
  mockSite(t, { [chapter(1)]: page("First", second), [second]: page("Second", chapter(2)), [chapter(2)]: page("Later", "") });
  const text = textOf(await bodyNovelCool(chapter(1)));
  assert.match(text, /^First line 1 .*First line 12 .*Second line 1 .*Second line 12 /);
  assert.doesNotMatch(text, /Later|Site menu/);
});

test("novelcool: a locked chapter is premium, not prose", async (t) => {
  mockSite(t, {
    [chapter(1)]: `<div class="chapter-reading-section"><p>Unlock this chapter to continue reading.</p></div>`,
  });
  await assert.rejects(bodyNovelCool(chapter(1)), (e) => e.lockedChapter === true);
});

test("novelcool: an unreachable latest chapter is an error, not a one-chapter book", async (t) => {
  mockSite(t, { [BOOK]: `<a href="${chapter(3)}">Latest</a>` });
  await assert.rejects(tocNovelCool(BOOK), /^Error: Incomplete chapter list: .*please try again$/);
});

test("novelcool: a down book page is a bounded honest error, not an empty list", async (t) => {
  // No routes: every route 404s (the live site's DNS delegation is
  // broken, so in production the ladder fails the same bounded way —
  // smartGetText's 20 s deadline caps the book-page fetch).
  mockSite(t, {});
  await assert.rejects(tocNovelCool(BOOK), /HTTP 404/);
});
