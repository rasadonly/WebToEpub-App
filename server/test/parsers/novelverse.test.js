import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelVerseTranslations } from "../../src/parsers/novelverse.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novelversetranslations.com";
const BOOK = `${SITE}/demo/`;
const link = (n) => `<a href="${SITE}/demo-chapter-${n}/">Part <b>${n}</b></a>`;

test("novelverse: merges the numbered list pages in chapter order", async (t) => {
  mockSite(t, {
    [BOOK]: `${link(10)}${link(2)}<a href="${SITE}/demo-chapter-2/#respond">Reply</a><a href="${SITE}/about/">About</a><a href="${BOOK}?lcp_page0=2">2</a><a href="${BOOK}?lcp_page0=3">3</a>`,
    [`${BOOK}?lcp_page0=2`]: link(1),
    [`${BOOK}?lcp_page0=3`]: link(11) + link(1),
  });
  assert.deepEqual(await tocNovelVerseTranslations(`${BOOK}?lcp_page0=2#list`), [1, 2, 10, 11].map((n) => ({ url: `${SITE}/demo-chapter-${n}/`, title: `Part ${n}` })));
});

test("novelverse: a list page that never loads is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: `${link(1)}<a href="${BOOK}?lcp_page0=2">2</a>` });
  await assert.rejects(tocNovelVerseTranslations(BOOK), /Incomplete chapter list/);
});

test("novelverse: a failed second page is an error even when the first lists nothing", async (t) => {
  mockSite(t, { [BOOK]: `<a href="${BOOK}?lcp_page0=2">2</a>` });
  await assert.rejects(tocNovelVerseTranslations(BOOK), /Incomplete chapter list/);
});
