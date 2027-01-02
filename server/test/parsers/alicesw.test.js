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
const { bodyAlicesw, tocAlicesw, _resetAliceswTicketCache } = await import("../../src/parsers/alicesw.js");
const { searchAlicesw } = await import("../../src/search/alicesw.js");

const SITE = "https://www.alicesw.com";
const entry = (id, index, title) => ({ id, chapter_no: id, book_id: 7, title, chapter_index: index, display_number: index, display_title: title });
const embedded = (...entries) => `<script>push("${JSON.stringify(entries).replace(/"/g, '\\"')}")</script>`;

/** Browser-session API whose in-page fetch returns `reply(url)`. */
function browserSession(reply) {
  return {
    "https://api.firecrawl.dev/v2/scrape": { data: { metadata: { scrapeId: "s1" } } },
    "https://api.firecrawl.dev/v2/scrape/s1/interact": ({ body, method }) => {
      if (method === "DELETE") return {};
      const urls = JSON.parse(body).code.match(/const items = (\[.*?\]);/)?.[1];
      const result = urls ? JSON.parse(urls).map(({ url }) => ({ url, status: 200, wall: false, html: reply(url) })) : { unlocked: true, len: 5000 };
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

test("alicesw: reads the chapter through the direct reader-ticket route, no browser session", async (t) => {
  _resetAliceswTicketCache();
  // content_encoded vector computed independently (RC4-drop256,
  // key "nb-rs-v1:testnonce:test-token") for the two paragraphs below.
  const requests = mockSite(t, {
    [`${SITE}/api/v1/reader/ticket`]: { data: { token: "test-token", expires_in: 1200 } },
    [`${SITE}/api/v1/chapters/101`]: { data: {
      can_read: true, chapter: { is_free: true }, content: "",
      content_nonce: "testnonce",
      content_encoded: "ZpXAqNnnQXY0qGIab3O8z2Td7LYsUyvo3ef6GFh2nb8IyPiDWY+6pyP+JY7zaWWDI+jWdmAiZwI9Xkbd+kcjK+A=",
    } },
  });
  assert.equal(await bodyAlicesw(`${SITE}/read/101`), "<p>First invented paragraph.</p><p>Second invented paragraph.</p>");
  assert.ok(!requests.some((r) => r.url.includes("firecrawl")), "direct route must not open a Firecrawl session");
  const ticketReq = requests.find((r) => r.url.endsWith("/reader/ticket"));
  assert.equal(ticketReq.headers.get("x-reader-client"), "web-reader-1");
  const body = JSON.parse(ticketReq.body);
  assert.ok(body.ts && body.nonce && /^[0-9a-f]{16}$/.test(body.sig));
  const chapterReq = requests.find((r) => r.url.endsWith("/chapters/101"));
  assert.equal(chapterReq.headers.get("x-reader-token"), "test-token");
  assert.equal(chapterReq.headers.get("x-reader-shield"), "1");
});

test("alicesw: a paid chapter is locked, never a teaser", async (t) => {
  _resetAliceswTicketCache();
  mockSite(t, {
    [`${SITE}/api/v1/reader/ticket`]: { data: { token: "test-token", expires_in: 1200 } },
    [`${SITE}/api/v1/chapters/103`]: { data: { can_read: false, chapter: { is_free: false }, content: "teaser" } },
  });
  await assert.rejects(bodyAlicesw(`${SITE}/read/103`), (e) => e.lockedChapter === true);
});

test("alicesw: guest login wall past the free chapters is locked, no Firecrawl burn", async (t) => {
  _resetAliceswTicketCache();
  const requests = mockSite(t, {
    [`${SITE}/api/v1/reader/ticket`]: { data: { token: "test-token", expires_in: 1200 } },
    [`${SITE}/api/v1/chapters/104`]: new Response(JSON.stringify({
      code: "GUEST_LOGIN_REQUIRED", guest_free_chapters: 30, guest_mode: "first_chapters",
      chapter: { is_free: true },
    }), { status: 401, headers: { "Content-Type": "application/json" } }),
  });
  await assert.rejects(
    bodyAlicesw(`${SITE}/read/104`),
    (e) => e.lockedChapter === true && e.loginRequired === true && /first 30 chapters/.test(e.message)
  );
  assert.ok(!requests.some((r) => r.url.includes("firecrawl")), "login wall must not open a Firecrawl session");
});

test("alicesw: direct refusal falls back to one bounded browser session", async (t) => {
  _resetAliceswTicketCache();
  const requests = mockSite(t, {
    [`${SITE}/api/v1/reader/ticket`]: new Response("no", { status: 403 }),
    ...browserSession(() => JSON.stringify({ data: { content: "First invented paragraph.\n\nSecond invented paragraph." } })),
  });
  assert.equal(await bodyAlicesw(`${SITE}/read/101`), "<p>First invented paragraph.</p><p>Second invented paragraph.</p>");
  assert.ok(requests.some((r) => r.body?.includes(`${SITE}/api/v1/chapters/101`)));
});

test("alicesw: a refused reader ticket is bounded blocked, not text or a hang", async (t) => {
  _resetAliceswTicketCache();
  mockSite(t, {
    [`${SITE}/api/v1/reader/ticket`]: new Response("no", { status: 403 }),
    ...browserSession(() => JSON.stringify({ error: "READER_TICKET_REQUIRED", detail: textOf(prose("Notice")) })),
  });
  await assert.rejects(
    bodyAlicesw(`${SITE}/read/102`),
    (e) => e.blocked === true && e.chapterRouteBounded === true && /reader ticket/.test(e.message)
  );
});

test("alicesw: search maps book_no to the book URL and nonsense to []", async (t) => {
  mockSite(t, {
    [`${SITE}/api/v1/search/books?q=demo`]: { data: { items: [
      { book_no: 42, title: "Demo Book", chapter_count: 7, author_name: "Ann" },
      { id: 9, title: "No book number" },
    ] } },
    [`${SITE}/api/v1/search/books?q=zzqqxx`]: { data: { items: [] } },
  });
  assert.deepEqual(await searchAlicesw("demo"), [{
    title: "Demo Book", url: `${SITE}/books/42`, chapters: 7,
    author: "Ann", language: "zh", source: "alicesw.com",
  }]);
  assert.deepEqual(await searchAlicesw("zzqqxx"), []);
});

test("alicesw: a gap that cannot be filled is an error, not a short book", async (t) => {
  const book = { [`${SITE}/books/7`]: `<h1>Demo Book</h1>${embedded(entry(11, 1, "One"), entry(14, 4, "Four"))}` };
  mockSite(t, { ...book, [`${SITE}/read/11`]: "<p>No next link</p>" });
  await assert.rejects(tocAlicesw(`${SITE}/books/7`), /Incomplete chapter list/);
  t.mock.restoreAll();
  mockSite(t, book);
  await assert.rejects(tocAlicesw(`${SITE}/books/7`), /Incomplete chapter list/);
});
