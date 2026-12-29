import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { pickChapter } from "./src/fetch/generic.js";
import { parseHtml } from "./src/fetch/html.js";
import { buildEpub, countEpubChapters, missingChapterContent, writeChapterFile } from "./src/epub.js";

const prose = (word, n = 12) => Array.from({ length: n }, (_, i) => `<p>${word} sentence ${i} of the story carries on for a while.</p>`).join("");
const menu = `<div class="menu">${Array.from({ length: 30 }, (_, i) => `<a href="/${i}">Menu item ${i}</a>`).join("")}</div>`;
const pick = (body, selectors) => pickChapter(parseHtml(`<html><body>${body}</body></html>`), selectors);

test("a chapter container beats the page wrapper around it", () => {
  const { html, layer } = pick(`<main>${menu}<div class="entry-content">${prose("Real")}</div></main>`);
  assert.equal(layer, "generic");
  assert.match(html, /Real sentence 11/);
  assert.doesNotMatch(html, /Menu item/);
});

test("the site's own selector comes first", () => {
  const { html, layer } = pick(`<div class="entry-content">${prose("Other")}</div><div id="mine">${prose("Mine")}</div>`, ["#mine"]);
  assert.equal(layer, "config");
  assert.match(html, /Mine sentence/);
});

test("an unknown layout uses the densest block, without menus or a longer comment section", () => {
  const { html, layer } = pick(`<main>${menu}<div class="x1">${prose("Real")}</div><div id="comments"><div>${prose("Comment", 60)}</div></div></main>`);
  assert.equal(layer, "density");
  assert.match(html, /Real sentence 11/);
  assert.doesNotMatch(html, /Menu item|Comment sentence/);
});

test("a chapter too short for the density check falls back to the page container", () => {
  const { html, layer, solid } = pick(`<article>${prose("Short", 5)}</article>`);
  assert.deepEqual([layer, solid], ["generic", true]);
  assert.match(html, /Short sentence 4/);
});

test("a page with no text is reported as failed, so blocked sites are still detected", () => {
  assert.deepEqual(pick("<div></div>"), { html: "", layer: "failed", solid: false });
});

test("a missing chapter keeps its place, links to the source and is not counted", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-missing-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const chapters = [
    { title: "One", content: "<p>First</p>" },
    { title: "Two & a half", content: missingChapterContent("https://example.com/c?a=1&b=2"), missing: true },
    { title: "Three", content: "<p>Third</p>" },
  ];
  for (const [i, c] of chapters.entries()) {
    c.file = path.join(dir, `${i}.xhtml`);
    await writeChapterFile(c.file, c);
  }
  const output = path.join(dir, "book.epub");
  await buildEpub(chapters, { title: "Book" }, {}, output);
  const buffer = await fs.readFile(output);
  const zip = await JSZip.loadAsync(buffer);
  const opf = await zip.file("OEBPS/content.opf").async("string");
  assert.deepEqual([...opf.matchAll(/idref="([^"]+)"/g)].map((m) => m[1]), ["chapter_001", "missing_002", "chapter_003"]);
  const page = await zip.file("OEBPS/missing_002.xhtml").async("string");
  assert.match(page, /could not be downloaded/);
  assert.match(page, /href="https:\/\/example\.com\/c\?a=1&amp;b=2"/);
  assert.equal(await countEpubChapters(buffer), 2);
});

test("a missing chapter without a web address has no link", () => {
  assert.doesNotMatch(missingChapterContent("javascript:alert(1)"), /href/);
});

test("a plain-text chapter (nifty.org) is wrapped and read", () => {
  const raw = "From: Author <author@example.com>\nSubject: Part 1\n\n" +
    Array.from({ length: 12 }, (_, i) => `Plain sentence ${i} of the story carries on for a while here.`).join("\n\n");
  const { html, solid } = pickChapter(parseHtml(raw), []);
  assert.equal(solid, true);
  assert.match(html, /Plain sentence 11/);
});
