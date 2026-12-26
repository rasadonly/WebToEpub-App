import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelCool, tocNovelCool } from "../../src/parsers/novelcool.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.novelcool.com";
const BOOK = `${SITE}/novel/Demo.html`;
const chapter = (n) => `${SITE}/chapter/Demo-Chapter-${n}/${100 + n}.html`;

test("novelcool: turns the newest-first list into reading order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/chapter/Other/9.html">Other book</a><div class="chp-item"><a href="/chapter/Demo-Chapter-2/102.html" title="Two">x</a></div>
      <div class="chp-item"><a href="/chapter/Demo-Chapter-1/101.html"><span class="chapter-item-title">One</span><span>Jan 1</span></a></div>`,
  });
  assert.deepEqual(await tocNovelCool(`${BOOK}?from=home`), [{ url: chapter(1), title: "One" }, { url: chapter(2), title: "Two" }]);
});

test("novelcool: walks back from the latest chapter when the list only holds advert links", async (t) => {
  const ad = (title) => `<div class="chp-item"><a href="https://ads.example.com/go/1" title="${title}">x</a></div>`;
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

test("novelcool: joins the pages of a chapter and stops before the next one", async (t) => {
  const page = (word, next) => `<nav>Site menu</nav><div class="chapter-reading-section">${prose(word)}</div><script>var next_page = "${next}";</script>`;
  const second = chapter(1).replace(".html", "-2.html");
  mockSite(t, { [chapter(1)]: page("First", second), [second]: page("Second", chapter(2)), [chapter(2)]: page("Later", "") });
  const text = textOf(await bodyNovelCool(chapter(1)));
  assert.match(text, /^First line 1 .*First line 12 .*Second line 1 .*Second line 12 /);
  assert.doesNotMatch(text, /Later|Site menu/);
});

test("novelcool: an unreachable latest chapter is an error, not a one-chapter book", async (t) => {
  mockSite(t, { [BOOK]: `<a href="${chapter(3)}">Latest</a>` });
  await assert.rejects(tocNovelCool(BOOK), /^Error: Incomplete chapter list: .*please try again$/);
});
