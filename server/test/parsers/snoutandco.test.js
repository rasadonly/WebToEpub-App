import test from "node:test";
import assert from "node:assert/strict";
import { bodySnoutAndCo, tocSnoutAndCo } from "../../src/parsers/snoutandco.js";
import { mockSite } from "./_harness.js";

const SITE = "https://snoutandco.ca";

test("snoutandco: lists the chapters of the chosen folder", async (t) => {
  mockSite(t, { [`${SITE}/demo/chapters.json`]: { chapters: [{ filename: "001.txt", title: "Arrival" }, { filename: "002.txt" }], extras: [{ filename: "art.txt", title: "Art" }] } });
  assert.deepEqual(await tocSnoutAndCo(`${SITE}/directory.html?folder=demo`), [
    { url: `${SITE}/demo/chapters/001.txt`, title: "Arrival" }, { url: `${SITE}/demo/chapters/002.txt`, title: "002.txt" },
  ]);
  assert.deepEqual(await tocSnoutAndCo(`${SITE}/directory.html`), []);
});

test("snoutandco: turns plain text into escaped paragraphs", async (t) => {
  mockSite(t, { [`${SITE}/demo/chapters/001.txt`]: "  Salt & sand.\r\n\r\nThe <end>.\n" });
  assert.equal(await bodySnoutAndCo(`${SITE}/demo/chapters/001.txt`), "<div><p>Salt &amp; sand.</p><p>The &lt;end&gt;.</p></div>");
});

test("snoutandco: a missing file is an error, not an empty chapter", async (t) => {
  mockSite(t, {});
  await assert.rejects(tocSnoutAndCo(`${SITE}/directory.html?folder=gone`), /HTTP 404/);
  await assert.rejects(bodySnoutAndCo(`${SITE}/demo/chapters/404.txt`), /HTTP 404/);
});
