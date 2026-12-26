import test from "node:test";
import assert from "node:assert/strict";
import { tocWuxiaWorldEu } from "../../src/parsers/wuxiaworldeu.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.wuxiaworld.eu";
const BOOK = `${SITE}/novel/demo`;
const page = (data) => `<a href="/chapter/other-9">Other book</a><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
const row = (n, title) => ({ url: `${SITE}/chapter/demo-${n}`, title });

test("wuxiaworldeu: joins the page data with the remaining list pages", async (t) => {
  mockSite(t, {
    [BOOK]: page({ buildId: "b1", props: { pageProps: { toc: { ranges: [1, 2, 3], items: [{ number: 2, title: " Two " }, { number: 1, title: "One" }, { number: 0, title: "Notice" }] } } } }),
    [`${SITE}/_next/data/b1/novel/demo.json?page=2`]: { pageProps: { toc: { items: [{ number: 3 }, { number: 2, title: "Repeat" }] } } },
    [`${SITE}/_next/data/b1/novel/demo.json?page=3`]: { pageProps: { toc: { items: [{ number: 4, title: "Four" }] } } },
  });
  assert.deepEqual(await tocWuxiaWorldEu(BOOK), [row(1, "One"), row(2, "Two"), row(3, "Chapter 3"), row(4, "Four")]);
});

test("wuxiaworldeu: a page without readable data returns no chapters", async (t) => {
  mockSite(t, { [BOOK]: "<p>Moved</p>", [`${SITE}/novel/broken`]: `<script id="__NEXT_DATA__">{oops</script>` });
  assert.deepEqual(await tocWuxiaWorldEu(BOOK), []);
  assert.deepEqual(await tocWuxiaWorldEu(`${SITE}/novel/broken`), []);
  assert.deepEqual(await tocWuxiaWorldEu(`${SITE}/about`), []);
});

test("wuxiaworldeu: a list page that keeps failing is reported", async (t) => {
  mockSite(t, { [BOOK]: page({ buildId: "b1", props: { pageProps: { toc: { ranges: [1, 2], items: [{ number: 1, title: "One" }] } } } }) });
  await assert.rejects(tocWuxiaWorldEu(BOOK), /Incomplete chapter list: .*please try again/);
});
