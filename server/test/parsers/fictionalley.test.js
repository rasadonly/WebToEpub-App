import test from "node:test";
import assert from "node:assert/strict";
import { tocFictionalley } from "../../src/parsers/fictionalley.js";
import { mockSite } from "./_harness.js";

const DIR = "https://www.fictionalley.org/authors/ann";

test("fictionalley: lists the story's own files by number", async (t) => {
  mockSite(t, { [`${DIR}/DEMO.html`]: `<a href="DEMO10a.html">Ten</a><a href="DEMO02a.html">Two</a><a href="DEMO01a.html">One</a><a href="DEMO01a.html">Start</a><a href="DEMO.html">Index</a><a href="TALE01a.html">Other story</a><a href="/authors/bob/DEMO03a.html">Other author</a><a href="mailto:a@example.com">Mail</a>` });
  assert.deepEqual(await tocFictionalley(`${DIR}/DEMO.html`), [
    { url: `${DIR}/DEMO01a.html`, title: "One" },
    { url: `${DIR}/DEMO02a.html`, title: "Two" },
    { url: `${DIR}/DEMO10a.html`, title: "Ten" },
  ]);
});

test("fictionalley: rejects addresses without a story and stories without files", async (t) => {
  mockSite(t, { [`${DIR}/DEMO.html`]: `<a href="TALE01a.html">Other story</a>` });
  await assert.rejects(tocFictionalley(`${DIR}/`), /no story file/);
  await assert.rejects(tocFictionalley(`${DIR}/DEMO.html`), /no chapter files/);
});

test("fictionalley: another story with the same first letters is not included", async (t) => {
  mockSite(t, { [`${DIR}/DEMO.html`]: `<a href="DEMO01.html">One</a><a href="DEMONS01.html">Other story</a><a href="DEMOepilogue.html">End</a>` });
  assert.deepEqual((await tocFictionalley(`${DIR}/DEMO.html`)).map((i) => i.title).sort(), ["End", "One"]);
});

test("fictionalley: keeps files that never use a plain number", async (t) => {
  mockSite(t, { [`${DIR}/DEMO.html`]: `<a href="DEMOch2.html">Two</a><a href="DEMOch1.html">One</a>` });
  assert.deepEqual((await tocFictionalley(`${DIR}/DEMO.html`)).map((i) => i.title), ["One", "Two"]);
});

test("fictionalley: a digit in the story name is not the chapter number", async (t) => {
  mockSite(t, { [`${DIR}/H2O.html`]: `<a href="H2O10.html">Ten</a><a href="H2O9.html">Nine</a>` });
  assert.deepEqual((await tocFictionalley(`${DIR}/H2O.html`)).map((i) => i.title), ["Nine", "Ten"]);
});

test("fictionalley: a one-chapter story is a one-chapter book, not an empty list", async (t) => {
  // relief.html redirects to relief01a.html in production; the fetched
  // page is the chapter itself and links no siblings.
  const prose = Array.from({ length: 20 }, (_, i) => `<p>Invented line ${i + 1} of a single chapter story used only for testing.</p>`).join("");
  mockSite(t, {
    [`${DIR}/solo.html`]: `<main id="content"><div class="card">Rating: G Chapters: 1</div><h1>Solo Tale</h1>${prose}</main>`,
    [`${DIR}/solo01a.html`]: `<main id="content"><h1>Solo Tale</h1>${prose}</main>`,
  });
  assert.deepEqual(await tocFictionalley(`${DIR}/solo.html`), [{ url: `${DIR}/solo.html`, title: "Solo Tale" }]);
  assert.deepEqual(await tocFictionalley(`${DIR}/solo01a.html`), [{ url: `${DIR}/solo01a.html`, title: "Solo Tale" }]);
});

test("fictionalley: a pasted chapter file lists the whole story from its dropdown", async (t) => {
  mockSite(t, {
    [`${DIR}/DEMO02.html`]: `<a href="#content">Skip to main content</a><a href="DEMO.html">Index</a><a href="DEMO01.html">Previous Chapter</a><a href="DEMO02.html">Next Chapter</a>` +
      `<select onchange="onChapterSelection(event);"><option value="DEMO00a"></option>` +
      `<option value="DEMO01">Chapter 01 - One</option><option value="DEMO02" selected>Chapter 02 - Two</option>` +
      `<option value="DEMO03">Chapter 03 - Three</option></select>`,
  });
  assert.deepEqual(await tocFictionalley(`${DIR}/DEMO02.html`), [
    { url: `${DIR}/DEMO01.html`, title: "Chapter 01 - One" },
    { url: `${DIR}/DEMO02.html`, title: "Chapter 02 - Two" },
    { url: `${DIR}/DEMO03.html`, title: "Chapter 03 - Three" },
  ]);
});
