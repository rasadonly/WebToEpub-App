import test from "node:test";
import assert from "node:assert/strict";
import { bodyGoogleSites, googleSitesMeta, tocGoogleSites } from "../../src/parsers/googlesites.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://sites.google.com/view/demo-site/demo-book";

test("googlesites: lists only this book's chapters, in number order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/view/demo-site/other-book/ob-1">Other book</a><a href="/view/demo-site/demo-book">Home</a>
      <a href="/view/demo-site/demo-book/db-10">Ten</a><a href="/view/demo-site/demo-book/db-2">Two</a><a href="/view/demo-site/demo-book/db-1"></a>`,
  });
  const items = await tocGoogleSites(`${BOOK}/db-2`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/db-1`, "Chapter 1"], [`${BOOK}/db-2`, "Two"], [`${BOOK}/db-10`, "Ten"],
  ]);
});

test("googlesites: keeps only the page's text paragraphs", async (t) => {
  mockSite(t, { [`${BOOK}/db-1`]: `<p>Report abuse</p><p class="zfr3Q CDt4Ke">First</p><p class="zfr3Q CDt4Ke"> </p><p class="zfr3Q CDt4Ke">Second&lt;3</p>` });
  assert.equal(await bodyGoogleSites(`${BOOK}/db-1`), "<p>First</p><p>Second&lt;3</p>");
});

test("googlesites: an address without a book, or a page without text, is an error", async (t) => {
  mockSite(t, { [`${BOOK}/db-1`]: "<p>Nothing</p>" });
  await assert.rejects(tocGoogleSites("https://sites.google.com/view/demo-site"), /novel path/);
  await assert.rejects(bodyGoogleSites(`${BOOK}/db-1`), /no readable content/);
});

test("googlesites: the book title drops the site name", async (t) => {
  mockSite(t, { [BOOK]: `<html><head><title>demo-site - Demo Book</title></head><body></body></html>` });
  assert.equal((await googleSitesMeta(BOOK)).title, "Demo Book");
});

test("googlesites: non-breaking spaces still separate words", async (t) => {
  mockSite(t, { [`${BOOK}/db-1`]: '<p class="zfr3Q CDt4Ke">Two&nbsp;words, zero\u200cwidth</p>' });
  assert.equal(await bodyGoogleSites(`${BOOK}/db-1`), "<p>Two words, zerowidth</p>");
});
