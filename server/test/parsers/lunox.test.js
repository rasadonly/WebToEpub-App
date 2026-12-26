import test from "node:test";
import assert from "node:assert/strict";
import { tocLunox } from "../../src/parsers/lunox.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://lunoxscans.com/series/demo/";

test("lunox: lists open chapters in order, with clean titles and no locked ones", async (t) => {
  const item = (href, name) => `<a class="lunox-chapter-item" href="${href}"><span class="lunox-chapter-name">${name}</span><span>1 Jan</span></a>`;
  mockSite(t, {
    [BOOK]: `<a href="/series/other/chapter-1/">Other book</a>${item("#", "Chapter 11")}${item("/series/demo/chapter-10/", "Chapter 10")}
      ${item("/series/demo/chapter-2/", "Chapter 2")}${item("/series/demo/chapter-2/", "Chapter 2")}${item("/series/demo/", "Demo")}`,
  });
  assert.deepEqual(await tocLunox(BOOK), [
    { url: `${BOOK}chapter-2/`, title: "Chapter 2" },
    { url: `${BOOK}chapter-10/`, title: "Chapter 10" },
  ]);
});

test("lunox: a book with only locked chapters returns no chapters", async (t) => {
  mockSite(t, { [BOOK]: '<a class="lunox-chapter-item" href="#">Chapter 1</a>' });
  assert.deepEqual(await tocLunox(BOOK), []);
});

test("lunox: keeps decimal chapters, between their neighbours", async (t) => {
  const item = (n) => `<a class="lunox-chapter-item" href="/series/demo/chapter-${n}/">Chapter ${n}</a>`;
  mockSite(t, { [BOOK]: `${item(13)}${item("12-5")}${item(12)}` });
  assert.deepEqual((await tocLunox(BOOK)).map((i) => i.url), [`${BOOK}chapter-12/`, `${BOOK}chapter-12-5/`, `${BOOK}chapter-13/`]);
});
