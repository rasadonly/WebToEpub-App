import test from "node:test";
import assert from "node:assert/strict";
import { tocNaver } from "../../src/parsers/naver.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novel.naver.com";
const page = (n) => `${SITE}/webnovel/list?novelId=5&page=${n}`;
const row = (n) => `<a href="/webnovel/detail?novelId=5&amp;volumeNo=${n}"><b>${n}화</b></a>`;
const expected = (count) => Array.from({ length: count }, (_, i) => ({ url: `${SITE}/webnovel/detail?novelId=5&volumeNo=${i + 1}`, title: `${i + 1}화` }));

test("naver: joins the newest-first pages in episode order", async (t) => {
  mockSite(t, {
    [page(1)]: `<a href="/webnovel/detail?novelId=6&amp;volumeNo=1">Other book</a>${row(11)}${row(10)}${row(9)}${row(8)}${row(7)}${row(6)}`,
    [page(2)]: [5, 4, 3, 2, 1].map(row).join(""),
    [page(3)]: row(1), // past the end the last page repeats
  });
  assert.deepEqual(await tocNaver(`${SITE}/webnovel/list?novelId=5`), expected(11));
});

test("naver: a page that stays unreachable is an error, not a short book", async (t) => {
  mockSite(t, { [page(1)]: row(11) });
  await assert.rejects(tocNaver(`${SITE}/webnovel/list?novelId=5`), /Incomplete chapter list/);
});

test("naver: an address without a novel id returns no chapters", async (t) => {
  mockSite(t, {});
  assert.deepEqual(await tocNaver(`${SITE}/webnovel/weekday`), []);
});
