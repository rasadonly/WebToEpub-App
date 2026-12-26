import test from "node:test";
import assert from "node:assert/strict";
import { tocKakuyomu } from "../../src/parsers/kakuyomu.js";
import { mockSite } from "./_harness.js";

const WORK = "https://kakuyomu.jp/works/1234";

test("kakuyomu: reads the episodes from the page's data", async (t) => {
  const state = {
    "Work:1234": { __typename: "Work", id: "1234", title: "Demo" },
    "Episode:501": { __typename: "Episode", id: "501", title: "第一話" },
    "Chapter:9": { __typename: "Chapter", id: "9", title: "第一章" },
    "Episode:502": { __typename: "Episode", id: "Episode:502", title: "第二話" },
  };
  mockSite(t, {
    [WORK]: `<a href="/works/1234/episodes/501">1話目から読む</a><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { __APOLLO_STATE__: state } } })}</script>`,
  });
  assert.deepEqual(await tocKakuyomu(WORK), [
    { url: `${WORK}/episodes/501`, title: "第一話" },
    { url: `${WORK}/episodes/502`, title: "第二話" },
  ]);
});

test("kakuyomu: falls back to the episode links when the data is missing or broken", async (t) => {
  const links = `<a href="/works/1234/episodes/501">第一話</a><a href="/works/1234/reviews">Reviews</a><a href="/works/1234/episodes/502">第二話</a>`;
  const expected = [{ url: `${WORK}/episodes/501`, title: "第一話" }, { url: `${WORK}/episodes/502`, title: "第二話" }];
  mockSite(t, { [WORK]: links, [`${WORK}?broken`]: `${links}<script id="__NEXT_DATA__">{"props":</script>` });
  assert.deepEqual(await tocKakuyomu(WORK), expected);
  assert.deepEqual(await tocKakuyomu(`${WORK}?broken`), expected);
});

test("kakuyomu: falls back to the episode links when the data lists no episodes", async (t) => {
  const data = { props: { pageProps: { __APOLLO_STATE__: { "Work:1234": { __typename: "Work", id: "1234" } } } } };
  mockSite(t, { [WORK]: `<a href="/works/1234/episodes/501">第一話</a><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>` });
  assert.deepEqual(await tocKakuyomu(WORK), [{ url: `${WORK}/episodes/501`, title: "第一話" }]);
});
