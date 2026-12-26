import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mockSite, prose, textOf } from "./_harness.js";

// Read once at import: a fake key turns the browser-session route on.
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "alicesw-test-"));
process.env.FIRECRAWL_API_KEY = "fake-key-for-tests";
process.env.FIRECRAWL_HOSTS = "alicesw.com";
process.env.JOB_STATE_DIR = stateDir;
test.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
const { bodyAlicesw, tocAlicesw } = await import("../../src/parsers/alicesw.js");

const SITE = "https://www.alicesw.com";
const entry = (id, index, title) => ({ id, chapter_no: id, book_id: 7, title, chapter_index: index, display_number: index, display_title: title });
const embedded = (...entries) => `<script>push("${JSON.stringify(entries).replace(/"/g, '\\"')}")</script>`;

/** Browser-session API whose in-page fetch returns `reply(url)`. */
function browserSession(reply) {
  return {
    "https://api.firecrawl.dev/v2/scrape": { data: { metadata: { scrapeId: "s1" } } },
    "https://api.firecrawl.dev/v2/scrape/s1/interact": ({ body, method }) => {
      if (method === "DELETE") return {};
      const urls = JSON.parse(body).code.match(/const urls = (\[.*?\]);/)?.[1];
      const result = urls ? JSON.parse(urls).map((url) => ({ url, status: 200, wall: false, html: reply(url) })) : { unlocked: true, len: 5000 };
      return { result: JSON.stringify(result) };
    },
  };
}

test("alicesw: lists the free chapters from the chapters API", async (t) => {
  mockSite(t, {
    [`${SITE}/books/7`]: `<h1>Demo</h1>${embedded(entry(101, 1, "One"))}`,
    [`${SITE}/api/v1/books/7/chapters`]: { data: [
      { chapter_no: 101, display_title: "One" },
      { chapter_no: 102, title: "Two" },
      { chapter_no: 103, display_title: "Paid", is_free: false },
    ] },
  });
  assert.deepEqual(await tocAlicesw(`${SITE}/books/7`), [
    { url: `${SITE}/read/101`, title: "One" },
    { url: `${SITE}/read/102`, title: "Two" },
  ]);
});

test("alicesw: without the API, walks next links to fill the gap between embedded chapters", async (t) => {
  const page = (title, next) => `<h2>Demo Book</h2>${embedded(entry(1, 1, title))}<a href="/read/${next}">下一章</a>`;
  mockSite(t, {
    [`${SITE}/read/11`]: `<a href="/books/7">Demo Book</a>${page("One", 12)}`,
    [`${SITE}/books/7`]: `<h1>Demo Book</h1><a href="/read/11">开始阅读</a><a href="/books/8">Another</a>${embedded(entry(11, 1, "One"), entry(14, 4, "Four"))}<a href="/read/15">Afterword 1,200 字 · today</a>`,
    [`${SITE}/read/12`]: page("Two", 13),
    [`${SITE}/read/13`]: page("Three", 14),
  });
  const items = await tocAlicesw(`${SITE}/read/11`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${SITE}/read/11`, "One"], [`${SITE}/read/12`, "Two"], [`${SITE}/read/13`, "Three"],
    [`${SITE}/read/14`, "Four"], [`${SITE}/read/15`, "Afterword"],
  ]);
});

test("alicesw: reads the chapter through the browser session", async (t) => {
  const requests = mockSite(t, browserSession(() => JSON.stringify({ data: { content: "First invented paragraph.\n\nSecond invented paragraph." } })));
  assert.equal(await bodyAlicesw(`${SITE}/read/101`), "<p>First invented paragraph.</p><p>Second invented paragraph.</p>");
  assert.ok(requests.some((r) => r.body?.includes(`${SITE}/api/v1/chapters/101`)));
});

test("alicesw: a refused reader ticket is reported as blocked, not as text", async (t) => {
  mockSite(t, browserSession(() => JSON.stringify({ error: "READER_TICKET_REQUIRED", detail: textOf(prose("Notice")) })));
  await assert.rejects(bodyAlicesw(`${SITE}/read/102`), (e) => e.blocked === true && /reader ticket/.test(e.message));
});

test("alicesw: a gap that cannot be filled is an error, not a short book", async (t) => {
  const book = { [`${SITE}/books/7`]: `<h1>Demo Book</h1>${embedded(entry(11, 1, "One"), entry(14, 4, "Four"))}` };
  mockSite(t, { ...book, [`${SITE}/read/11`]: "<p>No next link</p>" });
  await assert.rejects(tocAlicesw(`${SITE}/books/7`), /Incomplete chapter list/);
  t.mock.restoreAll();
  mockSite(t, book);
  await assert.rejects(tocAlicesw(`${SITE}/books/7`), /Incomplete chapter list/);
});
