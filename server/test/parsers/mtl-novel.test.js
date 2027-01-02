import test from "node:test";
import assert from "node:assert/strict";
import {
  bodyMtlNovel,
  metaMtlNovel,
  normalizeMtlNovelUrl,
  tocMtlNovel,
} from "../../src/parsers/mtl-novel.js";
import { searchMtlNovel } from "../../src/search/mtlnovel.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://mtl-novel.example/novel/demo/";
const TOC_HTML = `<a class="ch-link" href="/novel/demo/chapter-9-latest/">Latest</a><div class="ch-list"><a class="ch-link" href="/novel/demo/chapter-1-start/"> Chapter 1
      <span>Start</span></a><a class="ch-link" href="/novel/demo/chapter-2-next">Chapter 2</a><a class="ch-link" href="/novel/demo/chapter-1-start/">Again</a><a href="/login">Login</a></div>`;

test("mtl-novel: keeps every chapter in the list, once, in page order", async (t) => {
  mockSite(t, { [BOOK]: TOC_HTML });
  assert.deepEqual(await tocMtlNovel(BOOK), [
    { url: `${BOOK}chapter-1-start/`, title: "Chapter 1 Start" },
    { url: `${BOOK}chapter-2-next/`, title: "Chapter 2" },
  ]);
});

test("mtl-novel: slash-less and chapter URLs normalize to the served form", async (t) => {
  // The site 403s slash-less URLs; a pasted link must still open.
  const requests = mockSite(t, { [BOOK]: TOC_HTML });
  const fromSlashless = await tocMtlNovel("https://mtl-novel.example/novel/demo");
  const fromChapter = await tocMtlNovel(
    "https://mtl-novel.example/novel/demo/chapter-1-start"
  );
  assert.equal(fromSlashless.length, 2);
  assert.deepEqual(fromChapter, fromSlashless);
  assert.ok(requests.every((r) => r.url === BOOK));
  assert.equal(
    normalizeMtlNovelUrl("https://mtl-novel.com/novel/demo/chapter-1-x"),
    "https://mtl-novel.com/novel/demo/chapter-1-x/"
  );
});

test("mtl-novel: body is the prose block only, no settings/ad junk", async (t) => {
  const chapter = `${BOOK}chapter-1-start/`;
  mockSite(t, {
    [chapter]: `<button id="settings-toggle">Settings</button>
      <div class="widget_text chapter-ad"><div id="frame"></div></div>
      <div class="par" id="chapter-par"><p>First line.</p><p>Second line.</p></div>
      <div class="widget_text chapter-ad"><div id="frame"></div></div>`,
  });
  const html = await bodyMtlNovel(chapter.replace(/\/$/, ""));
  assert.match(html, /First line\./);
  assert.doesNotMatch(html, /Settings|chapter-ad/);
});

test("mtl-novel: meta reads title, info-table author, lazy cover", async (t) => {
  mockSite(t, {
    [BOOK]: `<h1 class="entry-title">Demo &amp; Title</h1>
      <img class="main-tmb" src="data:image/gif;base64,x" data-src="/wp-content/uploads/demo-cover.jpg">
      <div class="desc"><h2>Novel Summary</h2><p>A demo summary.</p></div>
      <table class="info">
        <tr><td class="tbl-lbl">Status</td><td>Ongoing</td></tr>
        <tr><td class="tbl-lbl">Author</td><td>  Demo Author  </td></tr>
      </table>
      <div class="ch-list"><a class="ch-link" href="/novel/demo/chapter-35-authority/">#35 Authority</a></div>`,
  });
  assert.deepEqual(await metaMtlNovel(BOOK.replace(/\/$/, "")), {
    title: "Demo & Title",
    author: "Demo Author",
    cover: "https://mtl-novel.example/wp-content/uploads/demo-cover.jpg",
    description: "A demo summary.",
  });
});

test("mtl-novel: search returns novel links, nonsense returns none", async (t) => {
  mockSite(t, {
    "https://mtl-novel.com/?s=demo": `<a href="https://mtl-novel.com/novel/">Novels</a>
      <a class="list-title" href="https://mtl-novel.com/novel/demo">Demo Title</a>
      <a class="list-title" href="https://mtl-novel.com/novel/demo/">Demo Title</a>`,
    "https://mtl-novel.com/?s=zzzzqqqq": `<p>No results found.</p>`,
  });
  assert.deepEqual(await searchMtlNovel("demo"), [
    {
      title: "Demo Title",
      url: "https://mtl-novel.com/novel/demo/",
      chapters: 0,
      author: "",
      language: "",
      source: "",
    },
  ]);
  assert.deepEqual(await searchMtlNovel("zzzzqqqq"), []);
});
