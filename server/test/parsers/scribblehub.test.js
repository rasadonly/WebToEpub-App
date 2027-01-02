import test from "node:test";
import assert from "node:assert/strict";
import { tocScribbleHub } from "../../src/parsers/scribblehub.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://www.scribblehub.com/series/7/demo/";
const url = (n) => `https://www.scribblehub.com/read/7-demo/chapter/${n}/`;
const links = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => `<a class="toc_a" href="${url(from - i)}">Chapter ${from - i}</a>`).join("");
const expected = (count) => Array.from({ length: count }, (_, i) => ({ url: url(i + 1), title: `Chapter ${i + 1}` }));

test("scribblehub: joins the newest-first pages into reading order", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: `<span class="cnt_toc">17</span><a href="/read/8-other/chapter/1/">Other book</a>${links(17, 3)}`,
    [`${BOOK}?toc=2`]: links(2, 1),
  });
  assert.deepEqual(await tocScribbleHub(`${BOOK}?toc=2`), expected(17));
  assert.equal(requests.length, 2);
});

test("scribblehub: without a chapter count it stops at the first empty page", async (t) => {
  mockSite(t, { [BOOK]: links(4, 3), [`${BOOK}?toc=2`]: links(3, 1), [`${BOOK}?toc=3`]: "<p>No chapters</p>" });
  assert.deepEqual(await tocScribbleHub(BOOK), expected(4));
});

test("scribblehub: a page that stays unreachable is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: `<span class="cnt_toc">31</span>${links(31, 17)}`, [`${BOOK}?toc=3`]: links(1, 1) });
  await assert.rejects(tocScribbleHub(BOOK), /^Error: Incomplete chapter list: .*please try again$/);
});

test("scribblehub: a count higher than the list still ends normally", async (t) => {
  mockSite(t, { [BOOK]: `<span class="cnt_toc">16</span>${links(15, 1)}`, [`${BOOK}?toc=2`]: "<p>No chapters</p>" });
  assert.deepEqual(await tocScribbleHub(BOOK), expected(15));
});

// --- Firecrawl-session route (fixture fetch injected: no credits spent) ---
import { scribbleHubChapters, scribbleHubLockedChapter, scribbleHubMeta, tocScribbleHubFirecrawl } from "../../src/parsers/scribblehub.js";

test("scribblehub firecrawl: whole TOC from one in-page ajax POST, reading order", async () => {
  const calls = [];
  const fetchHtml = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url === BOOK) return `<span class="cnt_toc">17</span>${links(17, 3)}`;
    if (url.endsWith("/wp-admin/admin-ajax.php")) return links(17, 1);
    throw new Error(`unexpected ${url}`);
  };
  assert.deepEqual(await tocScribbleHubFirecrawl(BOOK, fetchHtml), expected(17));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].opts.method, "POST");
  assert.match(calls[1].opts.body, /action=wi_getreleases_pagination&pagenum=-1&mypostid=7/);
});

test("scribblehub firecrawl: short ajax answer falls back to bounded ?toc=N walk", async () => {
  const fetchHtml = async (url, opts = {}) => {
    if (url === BOOK) return `<span class="cnt_toc">17</span>${links(17, 3)}`;
    if (opts.method === "POST") return links(17, 10); // short of the stated 17
    if (url === `${BOOK}?toc=2`) return links(2, 1);
    throw new Error(`unexpected ${url}`);
  };
  assert.deepEqual(await tocScribbleHubFirecrawl(BOOK, fetchHtml), expected(17));
});

test("scribblehub: scheduled/premium TOC rows are excluded, titled chapters stay", () => {
  const html = `<div class="toc_row"><a class="toc_a" href="${url(3)}">Chapter 3</a><span>Scheduled</span></div>`
    + `<div class="toc_row"><a class="toc_a" href="${url(2)}">Premium Chapter 2</a></div>`
    + `<div class="toc_row"><a class="toc_a" href="${url(1)}">Chapter 1</a><span>Patreon early access</span></div>`;
  assert.deepEqual(scribbleHubChapters(html, BOOK), [{ url: url(2), title: "Premium Chapter 2" }]);
});

test("scribblehub: locked interstitial detected, real prose is not", () => {
  assert.equal(scribbleHubLockedChapter("<p>This chapter is scheduled for release tomorrow.</p>"), true);
  assert.equal(scribbleHubLockedChapter(`<div>${"Real prose sentence. ".repeat(300)}</div>`), false);
});

test("scribblehub firecrawl meta: title/author/cover from the series page", async () => {
  const fetchHtml = async () => `<div class="fic_title">Demo Book</div><span class="auth_name_fic">Demo Author</span>`
    + `<div class="fic_image"><img src="/cover.jpg"></div><div class="wi_fic_desc">A demo.</div>`;
  assert.deepEqual(await scribbleHubMeta(BOOK, fetchHtml), {
    title: "Demo Book", author: "Demo Author",
    cover: "https://www.scribblehub.com/cover.jpg", description: "A demo.",
  });
});
