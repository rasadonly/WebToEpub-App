import test from "node:test";
import assert from "node:assert/strict";
import { bodyNeobook, neobookData, tocNeobook } from "../../src/parsers/neobook.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://neobook.org";
const READER = `${SITE}/reader/?book=b1&chapter=t2`;
const page = (data, rest = "") => `<a href="/reader/?book=zz&chapter=q">Other book</a>${rest}<script>var data = ${JSON.stringify(data)}; run({});</script>`;

test("neobook: lists the embedded chapters in their sort order", async (t) => {
  mockSite(t, { [`${SITE}/book/b1/`]: page({ chapters: [{ sort: 2, token: "t2", title: "Two" }, { sort: 1, token: "t1", title: "" }] }) });
  assert.deepEqual(await tocNeobook(`${SITE}/book/b1/`), [
    { url: `${SITE}/reader/?book=b1&chapter=t1`, title: "Chapter 1" },
    { url: READER, title: "Two" },
  ]);
});

test("neobook: embedded data may hold braces and quotes inside its text", () => {
  assert.deepEqual(neobookData('var data = {"a":"} \\"{","b":{"c":1}}; var x = {};'), { a: '} "{', b: { c: 1 } });
  assert.equal(neobookData("<p>No data</p>"), null);
});

test("neobook: returns the requested chapter, not its neighbour", async (t) => {
  mockSite(t, { [READER]: page({ chapters: [{ token: "t1", loaded: "1", data: { html: "<p>First</p>" } }, { token: "t2", loaded: "1", data: { html: "<p>Second</p>" } }] }) });
  assert.equal(await bodyNeobook(READER), "<p>Second</p>");
});

test("neobook: falls back to the page text when the chapter is not embedded", async (t) => {
  mockSite(t, { [READER]: page({ chapters: [{ token: "t2", loaded: "0" }] }, `<nav>Site menu</nav><div class="book-text">${prose("Plain")}</div>`) });
  const text = textOf(await bodyNeobook(READER));
  assert.match(text, /^Plain line 1 .*Plain line 12 /);
  assert.doesNotMatch(text, /Site menu/);
});
