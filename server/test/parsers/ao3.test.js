import test from "node:test";
import assert from "node:assert/strict";
import { ao3DownloadUrl, ao3EpubUrl, ao3OfficialEpub, ao3ParseWork, ao3WorkId, tocAo3 } from "../../src/parsers/ao3.js";

// Synthetic work in AO3's exact download markup (verified live
// 30 Dec 2026, work 84942966): preface meta, then per chapter a
// div.meta.group heading + notes, div.userstuff body, endnotes.
const WORK = `<html><head><title>Demo Work - demoauthor - Demo Fandom</title></head><body>
<div id="preface">
  <h2 class="toc-heading">Preface</h2>
  <div class="meta">
    <dl class="tags"><dt>Rating:</dt><dd><a href="https://archiveofourown.org/tags/General">General</a></dd></dl>
    <h1>Demo Work</h1>
    <div class="byline">by <a rel="author" href="https://archiveofourown.org/users/demoauthor/pseuds/demoauthor">demoauthor</a>, <a rel="author" href="https://archiveofourown.org/users/coauthor/pseuds/coauthor">coauthor</a></div>
    <p>Summary</p>
    <blockquote class="userstuff"><p>An invented summary.</p></blockquote>
  </div>
</div>
<div id="chapters" class="userstuff">
<div class="meta group">
  <h2 class="heading">Chapter 1: The Beginning</h2>
  <p>Chapter Notes</p>
  <blockquote class="userstuff"><p>Invented opening note.</p></blockquote>
</div>
<div class="userstuff"><p>Invented first chapter prose, long enough to be a chapter.</p><p>Second paragraph.<a class="endnote-link" href="#endnotes1">1</a></p></div>
<div class="meta" id="endnotes1">
  <p>Chapter End Notes</p>
  <blockquote class="userstuff"><p>Invented end note.</p></blockquote>
</div>
<div class="meta group">
  <h2 class="heading">Chapter 2: The End</h2>
</div>
<div class="userstuff"><p>Invented second chapter prose.</p></div>
</div>
<div id="afterword"><h2 class="toc-heading">Afterword</h2></div>
</body></html>`;

test("ao3: work id from works, chapter and download URLs; series rejected", () => {
  assert.equal(ao3WorkId("https://archiveofourown.org/works/84942966"), "84942966");
  assert.equal(ao3WorkId("https://archiveofourown.org/works/84942966/chapters/224229661"), "84942966");
  assert.equal(
    ao3WorkId("https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.html?updated_at=1790701137"),
    "84942966"
  );
  assert.equal(ao3WorkId("https://archiveofourown.org/series/12345"), null);
  assert.equal(ao3WorkId("https://example.com/works/84942966"), null);
  // Slug is ignored for .html and updated_at is not needed (verified live).
  assert.equal(ao3DownloadUrl("84942966"), "https://download.archiveofourown.org/downloads/84942966/work.html");
});

test("ao3: download HTML splits into meta + chapters with notes", () => {
  const work = ao3ParseWork(WORK, "1");
  assert.deepEqual(work.meta, {
    title: "Demo Work",
    author: "demoauthor, coauthor",
    cover: "",
    description: "An invented summary.",
  });
  assert.equal(work.chapters.length, 2);
  assert.equal(work.chapters[0].title, "Chapter 1: The Beginning");
  assert.match(work.chapters[0].html, /Invented opening note/);
  assert.match(work.chapters[0].html, /Invented first chapter prose/);
  assert.match(work.chapters[0].html, /Invented end note/);
  assert.doesNotMatch(work.chapters[0].html, /endnote-link/);
  assert.equal(work.chapters[1].title, "Chapter 2: The End");
  assert.match(work.chapters[1].html, /Invented second chapter prose/);
});

test("ao3: single-chapter work without a chapter heading", () => {
  const html = WORK.replace(/<div class="meta group">[\s\S]*?<\/div>\n<div class="userstuff">/, '<div class="userstuff">')
    .replace(/<div class="meta" id="endnotes1">[\s\S]*?<\/div>\n<div class="meta group">[\s\S]*?<\/div>\n<div class="userstuff">[\s\S]*?<\/div>/, "");
  const work = ao3ParseWork(html, "1");
  assert.equal(work.chapters.length, 1);
  assert.equal(work.chapters[0].title, "Demo Work");
  assert.match(work.chapters[0].html, /Invented first chapter prose/);
});

test("ao3: login/restricted page (no #chapters) is an honest restricted error", () => {
  assert.throws(
    () => ao3ParseWork("<html><body><h1>Log In</h1></body></html>", "1"),
    (e) => e.restricted && /restricted to registered AO3 users/.test(e.message)
  );
});

test("ao3: series link gets a pointer error, not a generic failure", async () => {
  await assert.rejects(tocAo3("https://archiveofourown.org/series/12345"), /series link, not a single work/);
});

test("ao3: official epub only from a download link carrying slug + updated_at", () => {
  assert.equal(
    ao3EpubUrl("https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.html?updated_at=1790701137"),
    "https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.epub?updated_at=1790701137"
  );
  assert.equal(
    ao3EpubUrl("https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.epub?updated_at=1790701137"),
    "https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.epub?updated_at=1790701137"
  );
  // Plain works link / missing or non-numeric updated_at: cannot upgrade,
  // caller builds from the .html download instead.
  assert.equal(ao3EpubUrl("https://archiveofourown.org/works/84942966"), null);
  assert.equal(ao3EpubUrl("https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.epub"), null);
  assert.equal(ao3EpubUrl("https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.epub?updated_at=abc"), null);
});

test("ao3: official epub bytes must be a real ZIP; refusal falls back", async () => {
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(2048)]);
  const ok = async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => zip });
  const got = await ao3OfficialEpub(
    "https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.html?updated_at=1790701137", ok);
  assert.equal(got.length, zip.length);
  const refused = async () => ({ ok: false, status: 302, headers: { get: () => "https://archiveofourown.org/404" }, body: { cancel: async () => {} }, arrayBuffer: async () => Buffer.alloc(0) });
  assert.equal(await ao3OfficialEpub(
    "https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.html?updated_at=1790701137", refused), null);
  const notZip = async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.alloc(2048, 0x3c) });
  assert.equal(await ao3OfficialEpub(
    "https://download.archiveofourown.org/downloads/84942966/Until_the_Ink_Dries.html?updated_at=1790701137", notZip), null);
  assert.equal(await ao3OfficialEpub("https://archiveofourown.org/works/84942966", ok), null);
});
