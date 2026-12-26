import test from "node:test";
import assert from "node:assert/strict";
import { tocXperimentalhamid, xperimentalhamidTagSlug } from "../../src/parsers/xperimentalhamid.js";
import { mockSite } from "./_harness.js";

const SITE = "https://xperimentalhamid.com";
const API = `${SITE}/wp-json/wp/v2`;
const post = (title, path) => ({ title: { rendered: title }, link: `${SITE}/${path}/` });
const pageUrl = (n) => `${API}/posts?tags=9&per_page=100&page=${n}`;

test("xperimentalhamid: reads the novel tag from every known address shape", async (t) => {
  const requests = mockSite(t, {});
  for (const path of [
    "tag/demo-hero/",
    "chapter-5-of-demo-hero-novel-free/",
    "demo-hero-novel-chapter-5/",
    "demo-hero-chapter-1-to-5/",
    "chapter-1-to-5-of-demo-hero-novel-free/",
  ]) assert.equal(await xperimentalhamidTagSlug(`${SITE}/${path}`), "demo-hero", path);
  assert.equal(requests.length, 0);
});

test("xperimentalhamid: finds the tag on the page when the address has none", async (t) => {
  mockSite(t, { [`${SITE}/welcome/`]: `<a href="/about/">About</a><a href="${SITE}/tag/demo-hero/">Demo Hero</a>` });
  assert.equal(await xperimentalhamidTagSlug(`${SITE}/welcome/`), "demo-hero");
});

test("xperimentalhamid: merges single and range posts from all pages in reading order", async (t) => {
  const filler = Array.from({ length: 96 }, (_, i) => post(`Site news ${i + 1}`, `news-${i + 1}`));
  mockSite(t, {
    [`${API}/tags?slug=demo-hero`]: [{ id: 9 }],
    [pageUrl(1)]: [
      post("Chapter 5 of Demo Hero", "ch-5"),
      post("Chapter 4 of Demo Hero", "ch-4"),
      post("Chapter 4 &#8211; 5 of Demo Hero", "range-4-5"), // both already have their own post
      post("Chapter 2 of Demo Hero", "ch-2"), // its text is inside the 1-3 range
      ...filler,
    ],
    [pageUrl(2)]: [post("Chapter 1 &#8211; 3 of Demo Hero", "range-1-3")],
    [pageUrl(3)]: [], [pageUrl(4)]: [], [pageUrl(5)]: [],
  });
  assert.deepEqual(await tocXperimentalhamid(`${SITE}/tag/demo-hero/`), [
    { url: `${SITE}/range-1-3/`, title: "Chapters 1–3" },
    { url: `${SITE}/ch-4/`, title: "Chapter 4" },
    { url: `${SITE}/ch-5/`, title: "Chapter 5" },
  ]);
});

test("xperimentalhamid: an unknown tag is an error", async (t) => {
  mockSite(t, { [`${API}/tags?slug=missing`]: [] });
  await assert.rejects(tocXperimentalhamid(`${SITE}/tag/missing/`), /tag not found for missing/);
});

// 100 single-chapter posts per page, except the last.
const fullPage = (n) => Array.from({ length: 100 }, (_, i) => post(`Chapter ${(n - 1) * 100 + i + 1} of Demo Hero`, `ch-${(n - 1) * 100 + i + 1}`));
const busy = () => new Response("busy", { status: 503 });
const noSuchPage = () => Response.json({ code: "rest_post_invalid_page_number" }, { status: 400 });

test("xperimentalhamid: a failed page is retried after the walk", async (t) => {
  let page3Seen = false;
  mockSite(t, {
    [`${API}/tags?slug=demo-hero`]: [{ id: 9 }],
    [pageUrl(1)]: fullPage(1),
    [pageUrl(2)]: () => (page3Seen ? fullPage(2) : busy()),
    [pageUrl(3)]: async () => { await new Promise((r) => setTimeout(r, 25000)); page3Seen = true; return [post("Chapter 201 of Demo Hero", "ch-201")]; },
    [pageUrl(4)]: noSuchPage, [pageUrl(5)]: noSuchPage,
  });
  const items = await tocXperimentalhamid(`${SITE}/tag/demo-hero/`);
  assert.deepEqual(items.map((i) => i.title), Array.from({ length: 201 }, (_, i) => `Chapter ${i + 1}`));
});

test("xperimentalhamid: a page that stays broken is an error, not a gap", async (t) => {
  mockSite(t, {
    [`${API}/tags?slug=demo-hero`]: [{ id: 9 }],
    [pageUrl(1)]: fullPage(1), [pageUrl(2)]: busy, [pageUrl(3)]: [post("Chapter 201 of Demo Hero", "ch-201")],
    [pageUrl(4)]: noSuchPage, [pageUrl(5)]: noSuchPage,
  });
  await assert.rejects(tocXperimentalhamid(`${SITE}/tag/demo-hero/`), /Incomplete chapter list: .*please try again/);
});

test("xperimentalhamid: a broken last page is an error too", async (t) => {
  mockSite(t, {
    [`${API}/tags?slug=demo-hero`]: [{ id: 9 }],
    [pageUrl(1)]: fullPage(1), [pageUrl(2)]: busy,
    [pageUrl(3)]: noSuchPage, [pageUrl(4)]: noSuchPage, [pageUrl(5)]: noSuchPage,
  });
  await assert.rejects(tocXperimentalhamid(`${SITE}/tag/demo-hero/`), /Incomplete chapter list/);
});

test("xperimentalhamid: a book that fills its last page ends there", async (t) => {
  const requests = mockSite(t, {
    [`${API}/tags?slug=demo-hero`]: [{ id: 9 }],
    ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [pageUrl(n), fullPage(n)])),
    ...Object.fromEntries([6, 7, 8, 9, 10].map((n) => [pageUrl(n), noSuchPage])),
  });
  assert.equal((await tocXperimentalhamid(`${SITE}/tag/demo-hero/`)).length, 500);
  assert.ok(!requests.some((r) => r.url === pageUrl(11)));
});
