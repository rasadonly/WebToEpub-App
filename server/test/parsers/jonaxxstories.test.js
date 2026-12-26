import test from "node:test";
import assert from "node:assert/strict";
import { tocJonaxxStories } from "../../src/parsers/jonaxxstories.js";
import { mockSite } from "./_harness.js";

const SITE = "https://jonaxxstories.com";
const LIST = `${SITE}/category/demo`;
const post = (slug) => `<a href="${SITE}/2020/01/02/${slug}/">${slug}</a>`;

test("jonaxxstories: puts the newest-first archive in reading order", async (t) => {
  mockSite(t, {
    [`${LIST}/`]: `${post("demo-wakas")}${post("demo-kabanata-10")}<a href="${SITE}/2020/01/02/demo-kabanata-10/#comments">3 comments</a>${post("other-kabanata-1")}<a href="${LIST}/page/2/">2</a>`,
    [`${LIST}/page/2/`]: post("demo-kabanata-2") + post("demo-kabanata-1") + post("demo-simula"),
  });
  const items = await tocJonaxxStories(`${SITE}/demo/`);
  const order = ["demo-simula", "demo-kabanata-1", "demo-kabanata-2", "demo-kabanata-10", "demo-wakas"];
  assert.deepEqual(items, order.map((slug) => ({ url: `${SITE}/2020/01/02/${slug}/`, title: slug })));
});

test("jonaxxstories: an archive page that never loads is an error, not a short book", async (t) => {
  mockSite(t, { [`${LIST}/`]: `${post("demo-kabanata-2")}<a href="${LIST}/page/2/">2</a>` });
  await assert.rejects(tocJonaxxStories(`${SITE}/demo/`), /Incomplete chapter list/);
});

test("jonaxxstories: a failed second page is an error even when the first lists nothing", async (t) => {
  mockSite(t, { [`${LIST}/`]: `<a href="${LIST}/page/2/">2</a>` });
  await assert.rejects(tocJonaxxStories(`${SITE}/demo/`), /Incomplete chapter list/);
});
