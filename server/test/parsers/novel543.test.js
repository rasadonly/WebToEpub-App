import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovel543, tocNovel543 } from "../../src/parsers/novel543.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://www.novel543.com/123";
const page = (word) => `<nav>Site menu</nav><div class="chapter-content">${prose(word)}<div class="ads">Advert</div></div><footer>Site footer</footer>`;

test("novel543: reads the full directory in number order", async (t) => {
  mockSite(t, {
    [`${BOOK}/dir`]: `<a href="/123/8096_10.html">第10章</a><a href="/123/8096_2.html"><span>第2章</span></a><a href="/123/8096_1.html">第1章</a>
      <a href="/123/8096_2.html">Again</a><a href="/123/">Book</a><a href="/456/dir">Other book</a>`,
  });
  assert.deepEqual(await tocNovel543(`${BOOK}/`), [
    { url: `${BOOK}/8096_1.html`, title: "第1章" }, { url: `${BOOK}/8096_2.html`, title: "第2章" }, { url: `${BOOK}/8096_10.html`, title: "第10章" },
  ]);
  assert.deepEqual(await tocNovel543("https://www.novel543.com/search"), []);
});

test("novel543: joins the continuation pages of a chapter", async (t) => {
  mockSite(t, { [`${BOOK}/8096_1.html`]: page("First"), [`${BOOK}/8096_1_2.html`]: page("Second"), [`${BOOK}/8096_1_3.html`]: page("Third") });
  const text = textOf(await bodyNovel543(`${BOOK}/8096_1.html`));
  assert.match(text, /^First line 1 .*First line 12 .*Second line 1 .*Second line 12 .*Third line 1 .*Third line 12 .*testing\.$/);
  assert.doesNotMatch(text, /Site menu|Advert|Site footer/);
});

test("novel543: leaves out other books' chapters, unless none carry this book's number", async (t) => {
  mockSite(t, {
    [`${BOOK}/dir`]: `<a href="/456/8096_5.html">Other book</a><a href="/123/8096_1.html">One</a>`,
    "https://www.novel543.com/789/dir": `<a href="/a789/8096_1.html">One</a>`,
  });
  assert.deepEqual(await tocNovel543(`${BOOK}/`), [{ url: `${BOOK}/8096_1.html`, title: "One" }]);
  assert.deepEqual(await tocNovel543("https://www.novel543.com/789/"), [{ url: "https://www.novel543.com/a789/8096_1.html", title: "One" }]);
});

test("novel543: keeps a short last part, and does not repeat a part", async (t) => {
  mockSite(t, {
    [`${BOOK}/8096_1.html`]: page("First"),
    [`${BOOK}/8096_1_2.html`]: `<nav>${prose("Menu")}</nav><div class="chapter-content"><p>A short ending.</p></div>`,
    [`${BOOK}/8096_2.html`]: page("Only"),
    [`${BOOK}/8096_2_2.html`]: page("Only"),
  });
  const text = textOf(await bodyNovel543(`${BOOK}/8096_1.html`));
  assert.match(text, /First line 12 .*testing\. A short ending\.$/);
  assert.doesNotMatch(text, /Menu/);
  assert.equal(textOf(await bodyNovel543(`${BOOK}/8096_2.html`)).match(/Only line 1 /g).length, 1);
});
