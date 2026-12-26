import test from "node:test";
import assert from "node:assert/strict";
import { tocPixivNovel } from "../../src/parsers/pixiv.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novel.pixiv.net";
const AJAX = "https://www.pixiv.net/ajax/novel";

test("pixiv: a single work is one chapter with its own title", async (t) => {
  mockSite(t, { [`${AJAX}/55`]: { body: { title: "Lone work", seriesNavData: null } } });
  assert.deepEqual(await tocPixivNovel(`${SITE}/works/55`), [{ url: `${SITE}/works/55`, title: "Lone work" }]);
});

test("pixiv: a work in a series leads to the whole series", async (t) => {
  mockSite(t, {
    [`${AJAX}/12`]: { body: { title: "Two", seriesNavData: { seriesId: 8 } } },
    [`${AJAX}/series/8/content_titles?last_order=0&order_by=asc`]: { body: { page: { series: [{ id: "11", title: "One" }, { id: "12", title: "", series: { contentOrder: 2 } }] } } },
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
