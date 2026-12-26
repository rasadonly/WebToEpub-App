import test from "node:test";
import assert from "node:assert/strict";
import { tocChireads } from "../../src/parsers/chireads.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://chireads.com/category/translatedtales/demo/";
const chapter = (n) => `https://chireads.com/translatedtales/demo/chapitre-${n}-titre/2024/01/0${n}/`;
const page = `<a href="${chapter(1)}">Commencer la Lecture</a><a href="${chapter(3)}">Chapitre 3 : Fin</a><a href="/category/original/">Romans</a>
  <div class="chapitre"><div class="title">Volume 1</div><a href="${chapter(2)}">Chapitre 2&nbsp;: Milieu</a><a href="${new URL(chapter(1)).pathname}">Chapitre 1 : Début</a></div>`;
const expected = [
  { url: chapter(1), title: "Chapitre 1 : Début" },
  { url: chapter(2), title: "Chapitre 2 : Milieu" },
  { url: chapter(3), title: "Chapitre 3 : Fin" },
];

test("chireads: merges volume lists with the latest chapters, in number order", async (t) => {
  mockSite(t, { [BOOK]: page });
  assert.deepEqual(await tocChireads(BOOK), expected);
});

test("chireads: a chapter address leads to its book", async (t) => {
  mockSite(t, { [BOOK]: page });
  assert.deepEqual(await tocChireads(chapter(2)), expected);
});

test("chireads: a page without chapters is an error", async (t) => {
  mockSite(t, { [BOOK]: "<a href='/contact/'>Contact</a>" });
  await assert.rejects(tocChireads(BOOK), /no chapters found/);
});
