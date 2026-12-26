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
