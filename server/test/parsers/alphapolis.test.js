import test from "node:test";
import assert from "node:assert/strict";
import { tocAlphapolis } from "../../src/parsers/alphapolis.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://www.alphapolis.co.jp/novel/1/2";

test("alphapolis: reads the embedded episode list in display order", async (t) => {
  const episodes = [
    { episodeNo: 2, url: "/novel/1/2/episode/20", mainTitle: "雨の\"音\" [前編]", dispOrder: 2, isPublic: true },
    { episodeNo: 1, url: "/novel/1/2/episode/10", mainTitle: " 朝 ", dispOrder: 1 },
    { episodeNo: 3, url: "/novel/1/2/episode/30", mainTitle: "非公開", dispOrder: 3, isPublic: false },
    { episodeNo: 4, url: "/novel/1/2/episode/40", dispOrder: 4 },
  ];
  mockSite(t, { [BOOK]: `<a href="/novel/9/9/episode/99">おすすめ</a><script>{"episodes":${JSON.stringify(episodes)},"tags":["x"]}</script>` });
  assert.deepEqual(await tocAlphapolis(BOOK), [
    { title: "朝", url: `${BOOK}/episode/10` },
    { title: "雨の\"音\" [前編]", url: `${BOOK}/episode/20` },
    { title: "Episode 4", url: `${BOOK}/episode/40` },
  ]);
});

test("alphapolis: missing or broken episode data gives no chapters", async (t) => {
  mockSite(t, { [BOOK]: `<p>No list</p>`, [`${BOOK}3`]: `<script>{"episodes":[{"url":}]}</script>` });
  assert.deepEqual(await tocAlphapolis(BOOK), []);
  assert.deepEqual(await tocAlphapolis(`${BOOK}3`), []);
});
