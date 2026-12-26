import test from "node:test";
import assert from "node:assert/strict";
import { bodyQuanben, tocQuanben } from "../../src/parsers/quanben.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://www.quanben.io/n/demo-book";

test("quanben: fills the gap between the first and last listed chapters", async (t) => {
  mockSite(t, {
    [`${BOOK}/list.html`]: `<a href="/n/demo-book/1.html">Start</a><a href="/n/demo-book/4.html">End</a><a href="/n/other/9.html">Other</a>`,
  });
  assert.deepEqual(await tocQuanben(`${BOOK}/`), [
    { url: `${BOOK}/1.html`, title: "Start" },
    { url: `${BOOK}/2.html`, title: "Chapter 2" },
    { url: `${BOOK}/3.html`, title: "Chapter 3" },
    { url: `${BOOK}/4.html`, title: "End" },
  ]);
});

test("quanben: an address without a book returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocQuanben("https://www.quanben.io/about"), []);
  assert.equal(requests.length, 0);
});

test("quanben: reads only the chapter text", async (t) => {
  mockSite(t, { [`${BOOK}/1.html`]: `<body><div class="nav">Site menu</div><div id="content">${prose("Story")}</div></body>` });
  const text = textOf(await bodyQuanben(`${BOOK}/1.html`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu/);
});
