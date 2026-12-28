import test from "node:test";
import assert from "node:assert/strict";
import { bodyPixivNovel, tocPixivNovel } from "../../src/parsers/pixiv.js";
import { mockSite } from "./_harness.js";
import { fetchChapterLinks } from "../../src/fetcher.js";

const SITE = "https://novel.pixiv.net";
const AJAX = "https://www.pixiv.net/ajax/novel";

test("pixiv: a single work is one chapter with its own title", async (t) => {
  mockSite(t, { [`${AJAX}/55`]: { body: { title: "Lone work", seriesNavData: null } } });
  assert.deepEqual(await tocPixivNovel(`${SITE}/works/55`), [{ url: `${SITE}/works/55`, title: "Lone work" }]);
});

test("pixiv: a work in a series leads to the whole series", async (t) => {
  mockSite(t, {
    [`${AJAX}/12`]: { body: { title: "Two", seriesNavData: { seriesId: 8 } } },
    [`${AJAX}/series/8/content_titles?last_order=0&order_by=asc`]: { body: [{ id: "11", title: "One", available: true }, { id: "12", title: "", available: true }] },
  });
  assert.deepEqual(await tocPixivNovel(`${SITE}/works/12`), [{ url: `${SITE}/works/11`, title: "One" }, { url: `${SITE}/works/12`, title: "Chapter 2" }]);
});

test("pixiv: reads the page's links when the series request has no list", async (t) => {
  mockSite(t, {
    [`${AJAX}/series/8/content_titles?last_order=0&order_by=asc`]: { body: {} },
    [`${SITE}/series/8`]: '<a href="/about">About</a><a href="/works/11">One</a><a href="/works/12">Two</a>',
  });
  assert.deepEqual(await tocPixivNovel(`${SITE}/series/8`), [{ url: `${SITE}/works/11`, title: "One" }, { url: `${SITE}/works/12`, title: "Two" }]);
});

test("pixiv: reads the text from the API without its markup", async (t) => {
  mockSite(t, { [`${AJAX}/55`]: { body: { content: "[chapter:Dawn]\r\nSalt & <stone>\n\n[uploadedimage:9][newpage]The [[rb:road > michi]] and [[jumpuri:map > https://example.com]]" } } });
  assert.equal(await bodyPixivNovel(`${SITE}/works/55`), "<h3>Dawn</h3>\n<p>Salt &amp; &lt;stone&gt;</p>\n<p>The road (michi) and map</p>");
});

test("pixiv: a work without text is an error", async (t) => {
  mockSite(t, { [`${AJAX}/55`]: { body: { content: "" } } });
  await assert.rejects(bodyPixivNovel(`${SITE}/works/55`), /no readable content/);
});

test("pixiv: older www.pixiv.net addresses open the same series", async (t) => {
  const series = { body: [{ id: "11", title: "One" }, { id: "12", title: "Two" }] };
  mockSite(t, {
    "https://www.pixiv.net/ajax/novel/series/5/content_titles?last_order=0&order_by=asc": series,
    "https://www.pixiv.net/ajax/novel/11": { body: { title: "One", seriesNavData: { seriesId: 5 } } },
  });
  for (const url of ["https://www.pixiv.net/novel/series/5", "https://www.pixiv.net/novel/show.php?id=11"]) {
    assert.deepEqual((await fetchChapterLinks(url)).map((i) => i.title), ["One", "Two"]);
  }
});

test("pixiv: a restricted series fails honestly, not as doomed chapters", async (t) => {
  mockSite(t, {
    [`${AJAX}/series/9/content_titles?last_order=0&order_by=asc`]: { body: [{ id: "21", title: "-----", available: false }, { id: "22", title: "-----", available: false }] },
  });
  await assert.rejects(tocPixivNovel(`${SITE}/series/9`), /restricted/);
});

test("pixiv: restricted works are left out of a readable series", async (t) => {
  mockSite(t, {
    [`${AJAX}/series/9/content_titles?last_order=0&order_by=asc`]: { body: [{ id: "21", title: "One", available: true }, { id: "22", title: "-----", available: false }] },
  });
  assert.deepEqual((await tocPixivNovel(`${SITE}/series/9`)).map((i) => i.title), ["One"]);
});
