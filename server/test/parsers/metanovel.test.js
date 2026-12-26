import test from "node:test";
import assert from "node:assert/strict";
import { tocMetanovel } from "../../src/parsers/metanovel.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://m.metanovel.org/book/5";

test("metanovel: joins the list pages and removes the doubled chapter prefix", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters/1`]: `<a href="/book/5/chapter/101">第1章 第一章 山路</a><a href="/book/5/chapter/102">第2章 </a><a href="/book/6/chapter/900">第9章 别的书</a><a href="/book/5/chapters/2">2</a>`,
    [`${BOOK}/chapters/2`]: `<a href="/book/5/chapter/102">第2章 </a><a href="/book/5/chapter/103">第3章 第三章 河边</a>`,
  });
  const items = await tocMetanovel(BOOK);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/chapter/101`, "第一章 山路"],
    [`${BOOK}/chapter/102`, "第2章"],
    [`${BOOK}/chapter/103`, "第三章 河边"],
  ]);
});

test("metanovel: an address without a book id gives no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocMetanovel("https://m.metanovel.org/rank"), []);
  assert.equal(requests.length, 0);
});

test("metanovel: a list page that cannot be loaded fails instead of shortening the book", async (t) => {
  mockSite(t, { [`${BOOK}/chapters/1`]: `<a href="/book/5/chapter/101">第一章</a><a href="/book/5/chapters/2">2</a>` });
  await assert.rejects(tocMetanovel(BOOK), /Incomplete chapter list: .*please try again/);
});
