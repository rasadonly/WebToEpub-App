import test from "node:test";
import assert from "node:assert/strict";
import { bodyLncrawl, lncrawlNovelMeta, tocLncrawl } from "../../src/parsers/lncrawl.js";
import { mockSite } from "./_harness.js";

const SITE = "https://lncrawl.bitanon.dev";
const NOVEL = "11111111-1111-1111-1111-111111111111";
const CHAPTER = "22222222-2222-2222-2222-222222222222";
const list = (offset, limit = 100) => `${SITE}/api/novel/${NOVEL}/chapters?offset=${offset}&limit=${limit}`;

test.beforeEach(() => {
  process.env.LNCRAWL_EMAIL = "reader@example.com";
  process.env.LNCRAWL_PASSWORD = "not-a-real-password";
});

test("lncrawl: pages through the chapter list with the login header", async (t) => {
  const requests = mockSite(t, {
    [list(0)]: { total: 3, items: [{ id: "a", serial: 1, title: "One" }, { id: "b", serial: 2 }] },
    [list(2)]: { total: 3, items: [{ id: "c", serial: 3, title: "Three" }] },
  });
  const items = await tocLncrawl(`${SITE}/novel/${NOVEL}`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [[`${SITE}/read/a`, "One"], [`${SITE}/read/b`, "Chapter 2"], [`${SITE}/read/c`, "Three"]]);
  assert.equal(requests.length, 2);
  const auth = requests[0].headers.get("authorization");
  assert.equal(Buffer.from(auth.replace("Basic ", ""), "base64").toString(), "reader@example.com:not-a-real-password");
});

test("lncrawl: without a login it explains what to set and sends nothing", async (t) => {
  delete process.env.LNCRAWL_PASSWORD;
  const requests = mockSite(t, {});
  await assert.rejects(tocLncrawl(`${SITE}/novel/${NOVEL}`), /set LNCRAWL_EMAIL and LNCRAWL_PASSWORD/);
  assert.equal(requests.length, 0);
});

test("lncrawl: turns plain text into paragraphs and keeps HTML as it is", async (t) => {
  let content = "First & <last>\nsame block\n\nNext block";
  mockSite(t, { [`${SITE}/api/chapter/${CHAPTER}/read`]: () => ({ content }) });
  assert.equal(await bodyLncrawl(`${SITE}/read/${CHAPTER}`), "<p>First &amp; &lt;last&gt;<br>same block</p><p>Next block</p>");
  content = "<p>Ready <em>made</em></p>";
  assert.equal(await bodyLncrawl(`${SITE}/read/${CHAPTER}`), content);
  content = " ";
  await assert.rejects(bodyLncrawl(`${SITE}/read/${CHAPTER}`), /no readable content yet/);
});

test("lncrawl: book details say whether the first chapter has text", async (t) => {
  mockSite(t, {
    [`${SITE}/api/novel/${NOVEL}`]: { title: "Demo", authors: "A. Writer", synopsis: "<p>Short  tale</p>" },
    [list(0, 1)]: { items: [{ id: "a", is_available: false }] },
  });
  assert.deepEqual(await lncrawlNovelMeta(NOVEL), { title: "Demo", author: "A. Writer", cover: "", description: "Short tale", hasContent: false });
});

test("lncrawl: text with only <br/> tags is HTML, not plain text", async (t) => {
  mockSite(t, { [`${SITE}/api/chapter/${CHAPTER}/read`]: { content: "One<br/>Two" } });
  assert.equal(await bodyLncrawl(`${SITE}/read/${CHAPTER}`), "One<br/>Two");
});
