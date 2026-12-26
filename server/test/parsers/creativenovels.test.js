import test from "node:test";
import assert from "node:assert/strict";
import { tocCreativeNovels } from "../../src/parsers/creativenovels.js";
import { mockSite } from "./_harness.js";

const SITE = "https://creativenovels.com";
const BOOK = `${SITE}/novel/demo/`;
const AJAX = `${SITE}/wp-admin/admin-ajax.php?action=lcp_category&catid=42&order=ASC`;
const EXPECTED = [{ url: `${SITE}/42/chapter-1/`, title: "Chapter 1" }, { url: `${SITE}/42/chapter-2/`, title: "Chapter 2" }];
const LINKS = `<a href="/42/chapter-1/">Chapter 1</a><a href="/42/chapter-2/">Chapter 2</a>`;

test("creativenovels: asks for the chapter list with either kind of post id", async (t) => {
  const routes = { [AJAX]: `${LINKS}<a href="/donate/">Donate</a><a href="#top">Top</a>` };
  mockSite(t, { ...routes, [BOOK]: `<script>var x = {"postId":42}</script>`, [`${SITE}/novel/second/`]: `<div data-post-id="42"></div>` });
  assert.deepEqual(await tocCreativeNovels(BOOK), EXPECTED);
  assert.deepEqual(await tocCreativeNovels(`${SITE}/novel/second/`), EXPECTED);
});

test("creativenovels: uses the links on the page when there is no post id or the list fails", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/other/chapter-9/">Other book</a><div class="chapter-list">${LINKS}</div>`,
    [`${SITE}/novel/second/`]: `<div data-post-id="42"></div><a href="/donate/">Donate</a>${LINKS}`,
  });
  assert.deepEqual(await tocCreativeNovels(BOOK), EXPECTED);
  assert.deepEqual(await tocCreativeNovels(`${SITE}/novel/second/`), EXPECTED);
});

test("creativenovels: uses the links on the page when WordPress has no list", async (t) => {
  mockSite(t, { [BOOK]: `<div data-post-id="42"></div><a href="/donate/">Donate</a>${LINKS}`, [AJAX]: "0" });
  assert.deepEqual(await tocCreativeNovels(BOOK), EXPECTED);
});
