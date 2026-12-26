import test from "node:test";
import assert from "node:assert/strict";
import { bodyWntl, tocWntl } from "../../src/parsers/wntl.js";
import { mockSite } from "./_harness.js";

const SITE = "https://wntl.net";

test("wntl: lists the chapters from the API", async (t) => {
  mockSite(t, { [`${SITE}/api/chapters/demo`]: { chapters: [{ id: "c1", number: 1, title: "Arrival" }, { id: "c2", number: 2 }], related: [{ id: "x9", title: "Other book" }] } });
  assert.deepEqual(await tocWntl(`${SITE}/novel/demo`), [
    { url: `${SITE}/read/demo/c1`, title: "Arrival" }, { url: `${SITE}/read/demo/c2`, title: "Chapter 2" },
  ]);
  await assert.rejects(tocWntl(`${SITE}/novel`), /No WNTL novel id/);
});

test("wntl: turns the chapter's markdown into paragraphs", async (t) => {
  mockSite(t, { [`${SITE}/api/chapter-content/demo/c1.md`]: "# Arrival\r\n\r\nSalt & sand.\nNext line.\n\n\nThe <end>." });
  assert.equal(await bodyWntl(`${SITE}/read/demo/c1`), "<h3>Arrival</h3>\n<p>Salt &amp; sand.<br/>Next line.</p>\n<p>The &lt;end&gt;.</p>");
});

test("wntl: uses the named file when the first guess misses", async (t) => {
  mockSite(t, {
    [`${SITE}/api/chapter-content/demo/c2.md`]: { error: "missing" },
    [`${SITE}/api/chapters/demo/c2`]: { chapter: { file: "part-two.md" } },
    [`${SITE}/api/chapter-content/demo/part-two.md`]: "Second story.",
  });
  assert.equal(await bodyWntl(`${SITE}/read/demo/c2`), "<p>Second story.</p>");
});

test("wntl: a 404 on the first guess also uses the named file", async (t) => {
  mockSite(t, { [`${SITE}/api/chapters/demo/c2`]: { chapter: { file: "part-two.md" } }, [`${SITE}/api/chapter-content/demo/part-two.md`]: "Second story." });
  assert.equal(await bodyWntl(`${SITE}/read/demo/c2`), "<p>Second story.</p>");
});

test("wntl: an API error is never returned as the story, but text in braces is", async (t) => {
  mockSite(t, {
    [`${SITE}/api/chapter-content/demo/c2.md`]: { error: "missing" }, [`${SITE}/api/chapters/demo/c2`]: {},
    [`${SITE}/api/chapter-content/demo/c3.md`]: "{System} You woke up.",
  });
  await assert.rejects(bodyWntl(`${SITE}/read/demo/c2`), /no readable content/);
  assert.equal(await bodyWntl(`${SITE}/read/demo/c3`), "<p>{System} You woke up.</p>");
});
