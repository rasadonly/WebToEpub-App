import test from "node:test";
import assert from "node:assert/strict";
import { bodyWuxiadreams, tocWuxiadreams, wuxiadreamsMeta, wuxiadreamsNovelSlug } from "../../src/parsers/wuxiadreams.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://wuxiadreams.com/novel/demo";
const link = (n, slug = "demo") => `<a href="/novel/${slug}/chapter-${n}"><span>Part ${n}</span><div>2 days ago</div></a>`;

test("wuxiadreams: merges every page of the list in chapter order", async (t) => {
  mockSite(t, {
    [BOOK]: `${link(2)}${link(1)}${link(9, "other")}<a href="/novel/demo/reviews">Reviews</a><a href="?page=2">2</a><a href="?page=3">3</a>`,
    [`${BOOK}?page=2`]: link(3) + link(2),
    [`${BOOK}?page=3`]: `<a href="/novel/demo/chapter-10"></a>`,
  });
  const items = await tocWuxiadreams(`${BOOK}?page=2`);
  assert.deepEqual(items.map((i) => [i.url, i.title]), [
    [`${BOOK}/chapter-1`, "Part 1"], [`${BOOK}/chapter-2`, "Part 2"], [`${BOOK}/chapter-3`, "Part 3"], [`${BOOK}/chapter-10`, "Chapter 10"],
  ]);
});

test("wuxiadreams: a list page that never loads is an error, not a short book", async (t) => {
  mockSite(t, { [BOOK]: `${link(1)}<a href="?page=2">2</a>` });
  await assert.rejects(tocWuxiadreams(BOOK), /Incomplete chapter list: 1 of 1/);
});

test("wuxiadreams: keeps only prose paragraphs and escapes them", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapter-1`]: `<p>Site notice</p><p class="whitespace-pre-wrap">Salt &amp; pepper &lt;3</p><p class="whitespace-pre-wrap"> </p><p class="whitespace-pre-wrap">The end.</p>`,
    [`${BOOK}/chapter-2`]: `<p>Site notice</p>`,
  });
  assert.equal(await bodyWuxiadreams(`${BOOK}/chapter-1`), "<p>Salt &amp; pepper &lt;3</p><p>The end.</p>");
  await assert.rejects(bodyWuxiadreams(`${BOOK}/chapter-2`), /no readable content/);
});

test("wuxiadreams: reads book details", async (t) => {
  mockSite(t, { [BOOK]: `<html><head><title>Ignored</title><meta property="og:title" content="Demo Book (novel)"><meta property="og:image" content="https://wuxiadreams.com/c.jpg"><meta property="og:description" content="Tea &amp; maps"></head><body><a href="/author/ann"><span>Ann Example</span><span>(ann)</span></a></body></html>` });
  assert.deepEqual(await wuxiadreamsMeta(BOOK), { title: "Demo Book", author: "Ann Example", cover: "https://wuxiadreams.com/c.jpg", description: "Tea & maps" });
  assert.equal(wuxiadreamsNovelSlug(`${BOOK}/chapter-4?x=1`), "demo");
  assert.equal(wuxiadreamsNovelSlug("https://wuxiadreams.com/novels"), null);
});

test("wuxiadreams: non-breaking spaces separate words, zero-width characters vanish", async (t) => {
  mockSite(t, { [`${BOOK}/chapter-3`]: `<p class="whitespace-pre-wrap">Hello&nbsp;wor&#8203;ld ag&#8204;ain</p>` });
  assert.equal(await bodyWuxiadreams(`${BOOK}/chapter-3`), "<p>Hello world again</p>");
});

test("wuxiadreams: decodes entities in the book title", async (t) => {
  mockSite(t, { [BOOK]: `<head><title>Ann&#39;s Book &amp; Tea (novel)</title></head>` });
  assert.equal((await wuxiadreamsMeta(BOOK)).title, "Ann's Book & Tea");
});
