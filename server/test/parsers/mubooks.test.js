import test from "node:test";
import assert from "node:assert/strict";
import { bodyMubooks, mubooksMeta, tocMubooks } from "../../src/parsers/mubooks.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://mubooks.com/novel/demo-book";
const push = (payload) => `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;

test("mubooks: lists this novel's chapters once each, in number order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/novel/demo-book/1">Start Reading</a><a href="/novel/demo-book/10">The End</a>
      <a href="/novel/demo-book/2">The Road</a><a href="/novel/demo-book/2">Duplicate</a>
      <a href="/novel/other-book/3">Other novel</a><a href="/novel/demo-book/reviews">Reviews</a>`,
  });
  const items = await tocMubooks(`${BOOK}?tab=chapters`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/1`, "Chapter 1"],
    [`${BOOK}/2`, "The Road"],
    [`${BOOK}/10`, "The End"],
  ]);
});

test("mubooks: joins the paragraphs streamed in the page's script data", async (t) => {
  mockSite(t, {
    [`${BOOK}/1`]: `<article><p>First line.</p></article>
      ${push(`["$","p","0",{"children":"First line."}]["$","div",null,{"children":"Site menu"}]`)}
      ${push(`["$","p","1",{"children":"She said \\"go\\" & <left>."}]`)}`,
  });
  assert.equal(await bodyMubooks(`${BOOK}/1`), `<p>First line.</p><p>She said "go" &amp; &lt;left&gt;.</p>`);
});

test("mubooks: uses the article when there is no script data, and rejects an empty page", async (t) => {
  mockSite(t, {
    [`${BOOK}/2`]: `<p>Site menu</p><article><p>Only line.</p></article>`,
    [`${BOOK}/3`]: `<p>Site menu</p><article></article>`,
  });
  assert.equal(await bodyMubooks(`${BOOK}/2`), "<p>Only line.</p>");
  await assert.rejects(bodyMubooks(`${BOOK}/3`), /no readable content/);
});

test("mubooks: takes title and author out of the page description", async (t) => {
  mockSite(t, {
    [BOOK]: `<meta property="og:title" content="Demo Book — MuBooks"><meta property="og:image" content="https://img.test/c.jpg">
      <meta property="og:description" content="Ann Writer&#x27;s ongoing fantasy web novel">`,
  });
  assert.deepEqual(await mubooksMeta(BOOK), {
    title: "Demo Book", author: "Ann Writer", cover: "https://img.test/c.jpg", description: "Ann Writer's ongoing fantasy web novel",
  });
});

test("mubooks: keeps repeated lines and styled words, and drops only a whole second copy", async (t) => {
  const p = (key, children) => JSON.stringify(["$", "p", key, { children }]);
  const chapter = [
    p("0", "No way."),
    p("1", ["He was ", ["$", "em", null, { children: "very" }], " late [again]."]),
    p("2", "No way."),
    p("3", "Mr.\u00a0Lin\u200b paid $5."),
    p("4", "$$5 was a lot."),
  ].join("");
  const chrome = JSON.stringify(["$", "p", "x", { className: "footer", children: "Site footer" }]);
  mockSite(t, { [`${BOOK}/1`]: push(chapter + chrome), [`${BOOK}/2`]: push(chapter) + push(chapter) });
  const expected = "<p>No way.</p><p>He was very late [again].</p><p>No way.</p><p>Mr. Lin paid $5.</p><p>$5 was a lot.</p>";
  assert.equal(await bodyMubooks(`${BOOK}/1`), expected);
  assert.equal(await bodyMubooks(`${BOOK}/2`), expected);
});

test("mubooks: locked/premium chapters are excluded, a chapter titled Locked stays", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/novel/demo-book/1">Open</a>
      <a href="/novel/demo-book/2" class="chapter locked">Coins only</a>
      <a href="/novel/demo-book/3" data-premium="1">Paid</a>
      <a href="/novel/demo-book/4">🔒 Sealed</a>
      <a href="/novel/demo-book/5">The Locked Door</a>`,
  });
  assert.deepEqual((await tocMubooks(BOOK)).map((i) => i.title), ["Open", "The Locked Door"]);
});

test("mubooks: a Cloudflare firewall block is a bounded blocked error", async (t) => {
  const wall = () => new Response("<title>Attention Required! | Cloudflare</title>", { status: 403 });
  mockSite(t, { [BOOK]: wall });
  await assert.rejects(
    tocMubooks(BOOK),
    (e) => e.blocked === true && /Cloudflare\s+firewall/.test(e.message)
  );
});

