import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelFire, tocNovelFire } from "../../src/parsers/novelfire.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://novelfire.net/book/demo";
const list = (...items) => `<ul class="chapter-list">${items.join("")}</ul>`;
const item = (n) => `<li><a href="/book/demo/chapter-${n}" title="Part ${n}"><span>${n}</span> Part ${n} 2 days ago</a></li>`;

test("novelfire: rewrites old addresses and follows the pagination", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters`]: `<a href="/book/demo/chapter-4">Latest</a>${list(item(1), item(2), `<li><a href="/book/demo/reviews">Reviews</a></li>`)}<a href="/book/demo/chapters?page=2">2</a>`,
    [`${BOOK}/chapters?page=2`]: list(item(3), `<li><a href="/book/demo/chapter-4"><i>4</i><b class="chapter-title">Finale</b> now</a></li>`),
  });
  assert.deepEqual(await tocNovelFire("https://novelfire.net/novel/demo/"), [
    { url: `${BOOK}/chapter-1`, title: "Part 1" },
    { url: `${BOOK}/chapter-2`, title: "Part 2" },
    { url: `${BOOK}/chapter-3`, title: "Part 3" },
    { url: `${BOOK}/chapter-4`, title: "Finale" },
  ]);
});

test("novelfire: works out the page count from the chapter total", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters`]: `<input type="number" max="5">${list(item(1), item(2))}`,
    [`${BOOK}/chapters?page=2`]: list(item(3), item(4)),
    [`${BOOK}/chapters?page=3`]: list(item(5)),
  });
  const items = await tocNovelFire(`${BOOK}/chapters`);
  assert.deepEqual(items.map((i) => i.url), [1, 2, 3, 4, 5].map((n) => `${BOOK}/chapter-${n}`));
});

test("novelfire: reads only the chapter text", async (t) => {
  mockSite(t, { [`${BOOK}/chapter-1`]: `<div>Site menu</div><div id="content">${prose("Story")}<div class="ads">Buy now</div><p style="display:none">Decoy</p></div>` });
  const text = textOf(await bodyNovelFire(`${BOOK}/chapter-1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|Buy now|Decoy/);
});
