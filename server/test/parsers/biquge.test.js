import test from "node:test";
import assert from "node:assert/strict";
import { bodyBiquge, tocBiquge } from "../../src/parsers/biquge.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://www.biquge.tw/book/123/";
const LIST = "https://www.biquge.tw/book/123/list.html";

test("biquge: the chapterlist anchor leads to the booklist chapter list", async (t) => {
  mockSite(t, {
    [BOOK]: `<div class="book"><h1>Demo</h1></div><a class="chapterlist" href="/book/123/list.html">Chapters</a>`,
    [LIST]: `<div class="booklist"><ul>
      <li><a href="/book/123/1.html">Chapter 1</a></li>
      <li><a href="/book/123/2.html">Chapter 2</a></li>
      <li><a href="/book/123/1.html">Chapter 1 again</a></li></ul></div>`,
  });
  assert.deepEqual(await tocBiquge(BOOK), [
    { url: "https://www.biquge.tw/book/123/1.html", title: "Chapter 1" },
    { url: "https://www.biquge.tw/book/123/2.html", title: "Chapter 2" },
  ]);
});

test("biquge: a pasted list page is read directly", async (t) => {
  mockSite(t, {
    [LIST]: `<div class="booklist"><ul><li><a href="1.html">Chapter 1</a></li></ul></div>`,
  });
  assert.deepEqual(await tocBiquge(LIST), [
    { url: "https://www.biquge.tw/book/123/1.html", title: "Chapter 1" },
  ]);
});

test("biquge: a Cloudflare wall is an honest blocked error, not a hang", async (t) => {
  mockSite(t, {
    [BOOK]: new Response("<title>Attention Required! | Cloudflare</title>", { status: 403 }),
  });
  await assert.rejects(tocBiquge(BOOK), (e) => e.blocked === true && /blocks server-side fetching/.test(e.message));
});

test("biquge: chapter parts join only through underscore next links", async (t) => {
  const ch = "https://www.biquge.tw/book/123/1.html";
  mockSite(t, {
    [ch]: `<div id="chaptercontent">${prose("First")}</div><a id="next_url" href="/book/123/1_2.html">next page</a>`,
    "https://www.biquge.tw/book/123/1_2.html":
      `<div id="chaptercontent">${prose("Second")}</div><a id="next_url" href="/book/123/2.html">next chapter</a>`,
  });
  const text = textOf(await bodyBiquge(ch));
  assert.match(text, /^First line 1 .*Second line 12 /);
});
