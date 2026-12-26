import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelBuddy, novelBuddyTitleId, tocNovelBuddy } from "../../src/parsers/novelbuddy.js";
import { mockSite } from "./_harness.js";

const API = "https://api.novelbuddy.me";

test("novelbuddy: turns the newest-first API list into reading order", async (t) => {
  mockSite(t, { [`${API}/titles/ab12/chapters`]: { data: { chapters: [{ id: "c3" }, { _id: "c2", title: "Two" }, { id: "c1", name: "One" }] } } });
  assert.deepEqual(await tocNovelBuddy("https://novelbuddy.me/titles/ab12-demo-book"), [
    { url: `${API}/titles/ab12/chapters/c1`, title: "One" },
    { url: `${API}/titles/ab12/chapters/c2`, title: "Two" },
    { url: `${API}/titles/ab12/chapters/c3`, title: "Chapter 3" },
  ]);
});

test("novelbuddy: resolves an old address by slug, then by exact search match", async (t) => {
  mockSite(t, {
    [`${API}/titles/by-slug/demo`]: { data: { new_url: "https://novelbuddy.me/titles/ab12-demo" } },
    [`${API}/titles/search?q=rare&page=1&limit=5`]: { data: { items: [{ id: "no", slug: "rare-two" }, { id: "yes", slug: "rare" }] } },
  });
  assert.equal(await novelBuddyTitleId("https://novelbuddy.com/novel/demo"), "ab12");
  assert.equal(await novelBuddyTitleId("https://novelbuddy.com/novel/rare"), "yes");
  await assert.rejects(novelBuddyTitleId("https://novelbuddy.com/novel/missing"), /title id not found/);
});

test("novelbuddy: falls back to the data embedded in the book page", async (t) => {
  mockSite(t, {
    "https://novelbuddy.com/novel/demo": `<script id="__NEXT_DATA__">{"props":{"pageProps":{"siteConfig":{"apiUrl":"https://api2.novelbuddy.me/"},"manga":{"id":"m5"}}}}</script>`,
    "https://api2.novelbuddy.me/titles/m5/chapters": { data: { chapters: [{ id: "c1", name: "One" }] } },
  });
  assert.deepEqual(await tocNovelBuddy("https://novelbuddy.com/novel/demo"), [{ url: "https://api2.novelbuddy.me/titles/m5/chapters/c1", title: "One" }]);
});

test("novelbuddy: returns the chapter content from the API", async (t) => {
  const url = `${API}/titles/ab12/chapters/c1`;
  mockSite(t, { [url]: { data: { chapter: { name: "One", content: "<p>Invented text.</p>" } } } });
  assert.equal(await bodyNovelBuddy(url), "<p>Invented text.</p>");
});
