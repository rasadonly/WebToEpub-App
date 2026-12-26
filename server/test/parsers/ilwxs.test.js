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
