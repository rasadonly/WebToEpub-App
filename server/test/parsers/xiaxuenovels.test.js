import test from "node:test";
import assert from "node:assert/strict";
import { tocXiaxueNovels } from "../../src/parsers/xiaxuenovels.js";
import { mockSite } from "./_harness.js";

const SITE = "https://xiaxuenovels.xyz";
const BOOK = `${SITE}/demo/`;

test("xiaxuenovels: prefers revised chapters and leaves out other books", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/demo/chapter-9-menu/">Menu</a><div class="sp-body"><a href="/demo/bsi-chapter-3-c/">Three</a><a href="/demo/bsi-chapter-2-b/">Two revised</a>
      <a href="/demo/chapter-1-a/">One</a><a href="/demo/chapter-2-b/">Two old</a><a href="/other/chapter-4-x/">Other book</a><a href="/demo/about/">About</a></div>`,
  });
  assert.deepEqual(await tocXiaxueNovels(BOOK), [
    { url: `${BOOK}chapter-1-a/`, title: "One" },
    { url: `${BOOK}bsi-chapter-2-b/`, title: "Two revised" },
    { url: `${BOOK}bsi-chapter-3-c/`, title: "Three" },
  ]);
});

test("xiaxuenovels: an address without a book returns no chapters", async (t) => {
  mockSite(t, { [`${SITE}/`]: '<div class="sp-body"><a href="/demo/chapter-1-a/">One</a></div>' });
  assert.deepEqual(await tocXiaxueNovels(`${SITE}/`), []);
});
