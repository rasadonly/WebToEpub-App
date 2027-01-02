import test from "node:test";
import assert from "node:assert/strict";
import { bodySnoutAndCo, tocSnoutAndCo } from "../../src/parsers/snoutandco.js";
import { mockSite } from "./_harness.js";

const SITE = "https://snoutandco.ca";
const WWW = "https://www.snoutandco.ca";
const index = { chapters: [{ filename: "001.txt", title: "Arrival" }, { filename: "002.txt" }], extras: [{ filename: "art.txt", title: "Art" }] };
const expected = [
  { url: `${SITE}/demo/chapters/001.txt`, title: "Arrival" },
  { url: `${SITE}/demo/chapters/002.txt`, title: "002.txt" },
];

test("snoutandco: lists the chapters of the chosen folder", async (t) => {
  mockSite(t, { [`${SITE}/demo/chapters.json`]: index });
  assert.deepEqual(await tocSnoutAndCo(`${SITE}/directory.html?folder=demo`), expected);
  // A chapter address names its book folder too.
  assert.deepEqual(await tocSnoutAndCo(`${SITE}/chapter.html?folder=demo&chapter=001.txt`), expected);
  assert.deepEqual(await tocSnoutAndCo(`${SITE}/demo/chapters/001.txt`), expected);
});

test("snoutandco: a folder-less address fails at once, not a home-page crawl", async (t) => {
  mockSite(t, {});
  await assert.rejects(
    tocSnoutAndCo(`${SITE}/directory.html`),
    (e) => /paste a book/.test(e.message) && e.restricted === true
  );
  await assert.rejects(tocSnoutAndCo(`${SITE}/`), /paste a book/);
  await assert.rejects(tocSnoutAndCo(`${SITE}/directory.html?folder=../etc`), /paste a book/);
});

test("snoutandco: falls back to the other host spelling when one does not answer", async (t) => {
  mockSite(t, {
    [`${WWW}/demo/chapters.json`]: () => new Response("boom", { status: 502 }),
    [`${SITE}/demo/chapters.json`]: index,
  });
  const out = await tocSnoutAndCo(`${WWW}/directory.html?folder=demo`);
  assert.deepEqual(out.map((c) => c.title), ["Arrival", "002.txt"]);
});

test("snoutandco: turns plain text into escaped paragraphs", async (t) => {
  mockSite(t, { [`${SITE}/demo/chapters/001.txt`]: "  Salt & sand.\r\n\r\nThe <end>.\n" });
  assert.equal(await bodySnoutAndCo(`${SITE}/demo/chapters/001.txt`), "<div><p>Salt &amp; sand.</p><p>The &lt;end&gt;.</p></div>");
  // Legacy chapter.html addresses read the same .txt file.
  assert.equal(
    await bodySnoutAndCo(`${SITE}/chapter.html?folder=demo&chapter=001.txt`),
    "<div><p>Salt &amp; sand.</p><p>The &lt;end&gt;.</p></div>"
  );
});

test("snoutandco: a missing file is an error, not an empty chapter", async (t) => {
  mockSite(t, { [`${SITE}/demo/chapters/empty.txt`]: "  \n\n" });
  await assert.rejects(tocSnoutAndCo(`${SITE}/directory.html?folder=gone`), /HTTP 404/);
  await assert.rejects(bodySnoutAndCo(`${SITE}/demo/chapters/404.txt`), /HTTP 404/);
  await assert.rejects(bodySnoutAndCo(`${SITE}/demo/chapters/empty.txt`), /empty/);
});
