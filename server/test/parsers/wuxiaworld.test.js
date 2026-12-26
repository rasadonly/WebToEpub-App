import test from "node:test";
import assert from "node:assert/strict";
import { bodyWuxiaWorld, tocWuxiaWorld } from "../../src/parsers/wuxiaworld.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://www.wuxiaworld.com/novel/demo";
const API = "https://api2.wuxiaworld.com/wuxiaworld.api.v2.Chapters/GetChapterList";

const varint = (n) => (n < 128 ? [n] : [(n & 0x7f) | 0x80, n >> 7]);
const field = (tag, bytes) => Buffer.from([tag, ...varint(bytes.length), ...bytes]);
const chapter = (name, slug) => field(0x0a, Buffer.concat([field(0x12, Buffer.from(name)), field(0x1a, Buffer.from(slug))]));
function grpcFrame(message) {
  const header = Buffer.alloc(5);
  header.writeUInt32BE(message.length, 1);
  return Buffer.concat([header, message, Buffer.from("\x80\0\0\0\x0fgrpc-status:0\r\n", "latin1")]);
}

test("wuxiaworld: decodes the binary chapter list", async (t) => {
  const longTitle = `Chapter 2: ${"long ".repeat(30)}title`;
  const requests = mockSite(t, {
    [BOOK]: `<script>window.__REACT_QUERY_STATE__ = {"queries":[{"state":{"data":{"item":{"id":77}}}}]};\n</script><a href="/novel/demo/demo-chapter-99">Latest</a>`,
    [API]: () => new Response(grpcFrame(Buffer.concat([chapter("Chapter 1: Café", "demo-chapter-1"), chapter(longTitle, "demo-chapter-2")]))),
  });
  assert.deepEqual(await tocWuxiaWorld(`${BOOK}/demo-chapter-1`), [
    { url: `${BOOK}/demo-chapter-1`, title: "Chapter 1: Café" },
    { url: `${BOOK}/demo-chapter-2`, title: longTitle },
  ]);
  const sent = requests.find((r) => r.url === API);
  assert.equal(sent.method, "POST");
  assert.deepEqual([...sent.body], [0, 0, 0, 0, 2, 0x08, 77]);
});

test("wuxiaworld: falls back to the links on the page", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel/demo/demo-chapter-1">One</a><a href="/novel/demo/demo-chapter-1">Start</a><a href="/novel/demo/demo-chapter-2">Two</a><a href="/novel/demo">About</a>` });
  assert.deepEqual(await tocWuxiaWorld(BOOK), [
    { url: `${BOOK}/demo-chapter-1`, title: "One" },
    { url: `${BOOK}/demo-chapter-2`, title: "Two" },
  ]);
});

test("wuxiaworld: reads only the chapter text", async (t) => {
  mockSite(t, { [`${BOOK}/demo-chapter-1`]: `<nav>Site menu</nav><div class="chapter-content">${prose("Story")}<script>track()</script></div>` });
  const text = textOf(await bodyWuxiaWorld(`${BOOK}/demo-chapter-1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|track/);
});
