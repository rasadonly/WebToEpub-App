import test from "node:test";
import assert from "node:assert/strict";
import { tocFicwad } from "../../src/parsers/ficwad.js";
import { mockSite } from "./_harness.js";

const SITE = "https://ficwad.com";

test("ficwad: lists a story's chapters once, in page order", async (t) => {
  mockSite(t, {
    [`${SITE}/story/100`]: `<a href="/a/writer">Author</a><div class="chapter_list"><a href="/story/101">1. Arrival</a><a href="/story/102">2. Bridge</a><a href="/story/101">Again</a></div><a href="/help">Help</a>`,
  });
  assert.deepEqual(await tocFicwad(`${SITE}/story/100`), [
    { url: `${SITE}/story/101`, title: "1. Arrival" }, { url: `${SITE}/story/102`, title: "2. Bridge" },
  ]);
});

test("ficwad: an author page with one story lists that story", async (t) => {
  mockSite(t, { [`${SITE}/a/writer`]: `<a href="/story/100">Demo Story</a><a href="/help">Help</a>` });
  assert.deepEqual(await tocFicwad(`${SITE}/a/writer`), [{ url: `${SITE}/story/100`, title: "Demo Story" }]);
});

const entry = (id, title) => `<h4><a href="/story/${id}">${title}</a></h4><span class="reviews"><a href="/story/${id}/reviews">3 reviews</a></span>`;

test("ficwad: leaves out the story's own page, review pages and other stories", async (t) => {
  mockSite(t, {
    [`${SITE}/story/100`]: `<div class="storylist">${entry(100, "Demo Story")}</div><div id="chapters"><ul class="storylist"><li>${entry(101, "Arrival")}</li><li>${entry(102, "Bridge")}</li></ul></div><aside>${entry(900, "Other story")}</aside>`,
  });
  assert.deepEqual(await tocFicwad(`${SITE}/story/100`), [
    { url: `${SITE}/story/101`, title: "Arrival" }, { url: `${SITE}/story/102`, title: "Bridge" },
  ]);
});

test("ficwad: a story without a chapter list is one chapter", async (t) => {
  mockSite(t, { [`${SITE}/story/100`]: `<div class="storylist">${entry(100, "Demo Story")}</div>` });
  assert.deepEqual(await tocFicwad(`${SITE}/story/100`), [{ url: `${SITE}/story/100`, title: "Demo Story" }]);
});
