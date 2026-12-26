import test from "node:test";
import assert from "node:assert/strict";
import { tocWebnovel } from "../../src/parsers/webnovel.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.webnovel.com";
const BOOK = `${SITE}/book/demo-book_700`;
const expected = [{ url: `${BOOK}/one_801`, title: "One" }, { url: `${BOOK}/two_802`, title: "Two" }];
const catalog = `<a href="/book/other-book_900">Other book</a><div class="volume-item"><ol><li><a href="/book/demo-book_700/one_801">One</a></li></ol></div>
  <div class="volume-item"><ol><li><a href="/book/demo-book_700/two_802">Two</a></li><li><a href="/book/demo-book_700/one_801">One</a></li></ol></div>`;

test("webnovel: a book address reads every volume of the catalog", async (t) => {
  mockSite(t, { [`${BOOK}/catalog`]: catalog });
  assert.deepEqual(await tocWebnovel(BOOK), expected);
});

test("webnovel: a chapter address leads to the same catalog", async (t) => {
  mockSite(t, { [`${BOOK}/catalog`]: catalog });
  assert.deepEqual(await tocWebnovel(`${BOOK}/two_802`), expected);
});

test("webnovel: a comic address reads the comic's catalog", async (t) => {
  mockSite(t, { [`${SITE}/comic/demo_55/catalog`]: '<a href="/comic/other_56">Other</a><ul class="content-list"><li><a href="/comic/demo_55/a_1">First</a></li></ul>' });
  assert.deepEqual(await tocWebnovel(`${SITE}/comic/demo_55`), [{ url: `${SITE}/comic/demo_55/a_1`, title: "First" }]);
});

test("webnovel: an unknown catalog layout lists only this book's chapters", async (t) => {
  mockSite(t, { [`${BOOK}/catalog`]: '<a href="/book/demo-book_700">Demo</a><a href="/book/other-book_900/x_1">Other book</a><a href="/book/demo-book_700/one_801">One</a><a href="/book/demo-book_700/two_802">Two</a>' });
  assert.deepEqual(await tocWebnovel(BOOK), expected);
});
