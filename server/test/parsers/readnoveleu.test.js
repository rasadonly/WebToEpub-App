import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadNovelEu, readnovelEuMeta, tocReadNovelEu } from "../../src/parsers/readnoveleu.js";
import { mockSite } from "./_harness.js";

const SITE = "https://readnovel.eu";
const page = (pageProps, extra = "") => `<body>${extra}<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></body>`;

test("readnoveleu: joins all list pages and orders by the number in the title", async (t) => {
  mockSite(t, {
    [`${SITE}/novel/demo`]: page({ toc: { ranges: [{ page: 1 }, { page: 2 }], items: [{ number: 1, title: "Chapter 3 Dusk" }, { number: 2, title: "Chapter 1 Dawn" }] } }, `<a href="/novel/demo?page=2#chapters">Page 2</a>`),
    [`${SITE}/novel/demo?page=2`]: page({ toc: { items: [{ number: 3, title: "Chapter 2 Noon" }, { number: 4 }] } }),
  });
  const items = await tocReadNovelEu(`${SITE}/novel/demo?page=2`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${SITE}/chapter/demo-2`, "Chapter 1 Dawn"],
    [`${SITE}/chapter/demo-3`, "Chapter 2 Noon"],
    [`${SITE}/chapter/demo-1`, "Chapter 3 Dusk"],
    [`${SITE}/chapter/demo-4`, "Chapter 4"],
  ]);
});

test("readnoveleu: a list page that cannot be loaded fails instead of shortening the book", async (t) => {
  mockSite(t, { [`${SITE}/novel/demo`]: page({ novel: { chapterCount: 150 }, toc: { items: [{ number: 1, title: "Chapter 1" }] } }) });
  await assert.rejects(tocReadNovelEu(`${SITE}/novel/demo`), /Incomplete chapter list: 1 of 1/);
});

test("readnoveleu: returns the paragraphs, escaped, without the page menu", async (t) => {
  mockSite(t, { [`${SITE}/chapter/demo-1`]: page({ data: { chapter: { paragraphs: ["Salt & <light>", "  ", { text: "Second line" }] } } }, "<nav>Menu</nav>") });
  assert.equal(await bodyReadNovelEu(`${SITE}/chapter/demo-1`), "<p>Salt &amp; &lt;light&gt;</p><p>Second line</p>");
});

test("readnoveleu: an empty chapter is an error", async (t) => {
  mockSite(t, { [`${SITE}/chapter/demo-2`]: page({ data: { chapter: { paragraphs: [] } } }) });
  await assert.rejects(bodyReadNovelEu(`${SITE}/chapter/demo-2`), /no readable content/);
});

test("readnoveleu: reads the book details", async (t) => {
  mockSite(t, { [`${SITE}/novel/demo`]: page({ novel: { title: "Demo", author: { name: "A. Writer" }, coverKey: "k1", description: "<p>A  short</p><p>tale</p>" } }) });
  assert.deepEqual(await readnovelEuMeta(`${SITE}/novel/demo`), { title: "Demo", author: "A. Writer", cover: "https://cdn.wuxiaworld.eu/k1-480.webp", description: "A short tale" });
});

test("readnoveleu: non-breaking spaces still separate words", async (t) => {
  mockSite(t, { [`${SITE}/chapter/demo-3`]: page({ data: { chapter: { paragraphs: ["one\u00a0two\u200cthree\ufeff"] } } }) });
  assert.equal(await bodyReadNovelEu(`${SITE}/chapter/demo-3`), "<p>one twothree</p>");
});
