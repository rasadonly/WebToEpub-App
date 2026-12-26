import test from "node:test";
import assert from "node:assert/strict";
import { bodyTianya, tocTianya } from "../../src/parsers/tianya.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://www.tianyabooks.com/demo/";

test("tianya: reads the index in page order without menu or anchor links", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/other/">别的书</a><div class="idx-list"><a href="#top">顶部</a><a href="1.html"> 第一章 </a><a href="2.html">第二章</a></div>` });
  assert.deepEqual(await tocTianya(BOOK), [{ url: `${BOOK}1.html`, title: "第一章" }, { url: `${BOOK}2.html`, title: "第二章" }]);
});

test("tianya: keeps the article and drops breadcrumbs, links and ads", async (t) => {
  mockSite(t, { [`${BOOK}1.html`]: `<div class="container">Site<div class="article"><div class="breadcrumb">Home</div><div class="meta">Author</div>${prose("River")}<div class="chapter-links">Next</div><div class="ad-bottom">Buy now</div></div></div>` });
  assert.equal(textOf(await bodyTianya(`${BOOK}1.html`)), textOf(prose("River")));
});

test("tianya: uses the page container when there is no article, else nothing", async (t) => {
  mockSite(t, { [`${BOOK}2.html`]: `<nav>Menu</nav><div class="container"><p>Older page.</p></div>`, [`${BOOK}3.html`]: `<p>Missing</p>` });
  assert.equal(textOf(await bodyTianya(`${BOOK}2.html`)), "Older page.");
  assert.equal(await bodyTianya(`${BOOK}3.html`), "");
});
