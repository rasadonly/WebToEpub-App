import test from "node:test";
import assert from "node:assert/strict";
import { bodyRealmRead, realmreadMeta, tocRealmRead } from "../../src/parsers/realmread.js";
import { mockSite, textOf } from "./_harness.js";

const BOOK = "https://www.realmread.com/novel/demo";
const para = (text) => `<div class="group relative transition-all duration-300 rounded-lg opacity-100"><div class="relative"><div>${text}</div></div><div><button>Comment on paragraph</button></div></div>`;

test("realmread: builds every chapter from the book's own total", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/novel/demo/chapter/1">One</a><a href="/novel/demo/chapter/2">Two</a><a href="/login">Login</a>
      <script>self.x="{\\"chapter_count\\":4,\\"similar\\":[{\\"chapter_count\\":90}]}"</script>`,
  });
  const items = await tocRealmRead(`${BOOK}/chapter/2`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [1, 2, 3, 4].map((n) => [`${BOOK}/chapter/${n}`, `Chapter ${n}`]));
});

test("realmread: uses the last linked chapter when the total is missing, and rejects an empty book", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/novel/demo/chapter/1">One</a><a href="/novel/demo/chapter/3">Last</a>`, "https://www.realmread.com/novel/empty": "<p>Soon</p>" });
  assert.deepEqual((await tocRealmRead(BOOK)).map((i) => i.url), [1, 2, 3].map((n) => `${BOOK}/chapter/${n}`));
  await assert.rejects(tocRealmRead("https://www.realmread.com/novel/empty"), /no chapters found/);
});

test("realmread: reads the paragraphs without the comment buttons", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapter/1`]: `<nav>Site menu</nav><article><h1>Heading</h1>${para("First\u200B part.")}${para("Salt &amp; sand.")}</article><footer>Site footer</footer>`,
    [`${BOOK}/chapter/2`]: "<article><h1>Heading</h1></article>",
  });
  assert.equal(await bodyRealmRead(`${BOOK}/chapter/1`), "<p>First part.</p><p>Salt &amp; sand.</p>");
  await assert.rejects(bodyRealmRead(`${BOOK}/chapter/2`), /no readable content/);
});

test("realmread: splits the title and author", async (t) => {
  mockSite(t, { [BOOK]: `<head><meta property="og:title" content="Demo Road by A. Writer — Read Free | RealmRead"><meta property="og:image" content="https://img.example/c.jpg"><meta property="og:description" content="An  invented book."></head>` });
  assert.deepEqual(await realmreadMeta(BOOK), { title: "Demo Road", author: "A. Writer", cover: "https://img.example/c.jpg", description: "An invented book." });
});

test("realmread: chapters of similar novels do not lengthen the book", async (t) => {
  mockSite(t, { [BOOK]: `<script>self.x="{\\"chapter_count\\":2}"</script><a href="/novel/demo/chapter/2">Last</a><a href="/novel/other/chapter/5">Similar</a>` });
  assert.deepEqual((await tocRealmRead(BOOK)).map((i) => i.url), [`${BOOK}/chapter/1`, `${BOOK}/chapter/2`]);
});
