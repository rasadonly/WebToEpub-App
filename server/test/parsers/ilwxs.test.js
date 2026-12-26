import test from "node:test";
import assert from "node:assert/strict";
import { tocIlwxsMobile } from "../../src/parsers/ilwxs.js";
import { mockSite } from "./_harness.js";

const SITE = "https://m.ilwxs.com";
const link = (n, book = 7) => `<a href="/shu/${book}/${n}.html">第${n}章</a>`;

test("ilwxs: merges the list pages in order without other books", async (t) => {
  mockSite(t, {
    [`${SITE}/shu/7/`]: `${link(101)}${link(102)}${link(5, 8)}<a href="/shu/7_2/">2</a><a href="/shu/7_3/">3</a><a href="/top.html">Top</a>`,
    [`${SITE}/shu/7_2/`]: link(102) + link(103),
    [`${SITE}/shu/7_3/`]: link(104),
  });
  assert.deepEqual(await tocIlwxsMobile(`${SITE}/shu/7/`), [101, 102, 103, 104].map((n) => ({ url: `${SITE}/shu/7/${n}.html`, title: `第${n}章` })));
});

test("ilwxs: an address that is not a book returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocIlwxsMobile(`${SITE}/top/`), []);
  assert.equal(requests.length, 0);
});

test("ilwxs: a list page that never loads is an error, not a shorter book", async (t) => {
  mockSite(t, { [`${SITE}/shu/7/`]: `${link(101)}<a href="/shu/7_2/">2</a>` });
  await assert.rejects(tocIlwxsMobile(`${SITE}/shu/7/`), /Incomplete chapter list/);
});

test("ilwxs: the address of a later list page still gives the whole book", async (t) => {
  mockSite(t, {
    [`${SITE}/shu/7/`]: `${link(101)}<a href="/shu/7_2/">2</a>`,
    [`${SITE}/shu/7_2/`]: `${link(102)}<a href="/shu/7_1/">1</a>`,
  });
  assert.deepEqual((await tocIlwxsMobile(`${SITE}/shu/7_2/`)).map((i) => i.title), ["第101章", "第102章"]);
});

test("ilwxs: the newest-chapter shortcut above the list does not move that chapter to the front", async (t) => {
  const BOOK = "https://m.ilwxs.com/shu/7";
  const row = (n) => `<a href="/shu/7/${n}.html">Chapter ${n}</a>`;
  mockSite(t, { [`${BOOK}/`]: row(4) + row(1) + row(2) + `<a href="/shu/7_2/">2</a>`, [`${BOOK}_2/`]: row(4) + row(3) + row(4) });
  assert.deepEqual((await tocIlwxsMobile(`${BOOK}/`)).map((i) => i.title), ["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"]);
});
