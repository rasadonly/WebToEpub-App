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

test("chireads: leaves out other books but keeps older chapters without a book address", async (t) => {
  const old = "https://chireads.com/sur-le-web/chapitre-2-titre/2017/08/18/";
  mockSite(t, { [BOOK]: `<a href="/original/autre/chapitre-900-x/2024/01/01/">Chapitre 900</a><a href="${chapter(1)}">Chapitre 1</a><a href="${old}">Chapitre 2</a>` });
  assert.deepEqual((await tocChireads(BOOK)).map((i) => i.url), [chapter(1), old]);
});

test("chireads: keeps every chapter when none carries the book's address", async (t) => {
  const renamed = "https://chireads.com/translatedtales/ancien-nom/chapitre-1-x/2024/01/01/";
  mockSite(t, { [BOOK]: `<a href="${renamed}">Chapitre 1</a>` });
  assert.deepEqual(await tocChireads(BOOK), [{ url: renamed, title: "Chapitre 1" }]);
});

test("chireads: keeps every chapter when numbering restarts in each volume", async (t) => {
  const link = (volume, n) => `https://chireads.com/translatedtales/demo/chapitre-${n}-tome-${volume}/2024/0${volume}/01/`;
  const block = (volume, numbers) => `<div class="refresh-detail-segment"><ul class="refresh-detail-chapter-list">${numbers.map((n) => `<li><a href="${link(volume, n)}">Chapitre ${n}</a></li>`).join("")}</ul></div>`;
  mockSite(t, { [BOOK]: `<a href="${link(1, 1)}">Commencer la Lecture</a><a href="${link(2, 2)}">Chapitre 2</a>${block(1, [1, 2])}${block(2, [1, 2])}` });
  assert.deepEqual((await tocChireads(BOOK)).map((i) => i.url), [link(1, 1), link(1, 2), link(2, 1), link(2, 2)]);
});
