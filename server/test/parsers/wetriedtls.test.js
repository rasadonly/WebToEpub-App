import test from "node:test";
import assert from "node:assert/strict";
import { tocWeTriedTls } from "../../src/parsers/wetriedtls.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://wetriedtls.com/series/demo";
const list = (page) => `https://api.wetriedtls.com/chapters/31?page=${page}&perPage=100&query=&order=asc`;

test("wetriedtls: joins the free chapter pages in order and leaves paid ones out", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `<a href="/series/other">Other</a><script>{\\"series_id\\":31}</script>`,
    [list(1)]: { meta: { last_page: 2 }, data: [{ index: "2", chapter_slug: "chapter-2", chapter_name: "Chapter 2" }, { index: "1", chapter_slug: "chapter-1", chapter_name: "Chapter 1", chapter_title: "Arrival" }] },
    [list(2)]: { meta: { last_page: 2 }, data: [{ index: "2.5", chapter_slug: "chapter-2-5", chapter_name: "Chapter 2.5" }, { index: "3" }] },
    "https://api.wetriedtls.com/chapters/31/paid": { data: [{ index: "4", chapter_slug: "chapter-4" }] },
  });
  assert.deepEqual(await tocWeTriedTls(BOOK), [
    { url: `${BOOK}/chapter-1`, title: "Arrival" },
    { url: `${BOOK}/chapter-2`, title: "Chapter 2" },
    { url: `${BOOK}/chapter-2-5`, title: "Chapter 2.5" },
  ]);
  assert.ok(!requests.some((r) => r.url.includes("/paid")));
});

test("wetriedtls: a page without a series id gives no chapters", async (t) => {
  mockSite(t, { [BOOK]: `<p>Not a series</p>` });
  assert.deepEqual(await tocWeTriedTls(BOOK), []);
});

test("wetriedtls: retries a failed list page once, then fails instead of shortening the book", async (t) => {
  let failures = 1;
  mockSite(t, {
    [BOOK]: `series_id:31`,
    [list(1)]: { meta: { last_page: 2 }, data: [{ index: 1, chapter_slug: "chapter-1", chapter_name: "Chapter 1" }] },
    [list(2)]: () => failures-- > 0 ? new Response("busy", { status: 503 }) : { data: [{ index: 2, chapter_slug: "chapter-2", chapter_name: "Chapter 2" }] },
  });
  assert.deepEqual((await tocWeTriedTls(BOOK)).map((i) => i.title), ["Chapter 1", "Chapter 2"]);
  failures = 2;
  await assert.rejects(tocWeTriedTls(BOOK), /Incomplete chapter list: .*please try again/);
});

test("wetriedtls: a pasted chapter URL still builds series chapter links", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapter-1`]: `series_id:31`,
    [list(1)]: { meta: { last_page: 1 }, data: [{ index: "1", chapter_slug: "chapter-1", chapter_name: "Chapter 1" }, { index: "2", chapter_slug: "chapter-2", chapter_name: "Chapter 2" }] },
  });
  assert.deepEqual((await tocWeTriedTls(`${BOOK}/chapter-1`)).map((i) => i.url), [`${BOOK}/chapter-1`, `${BOOK}/chapter-2`]);
});
