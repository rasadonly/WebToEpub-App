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

test("webnovelonline: underscore slug normalises to the API hyphen slug", async (t) => {
  const requests = mockSite(t, {
    [`${API}/titles/by-slug/the-beginning-after-the-end`]: { data: { new_url: "/titles/rLDgJxYv-the-beginning-after-the-end", title_sqid: "rLDgJxYv" } },
    [`${API}/titles/rLDgJxYv/chapters`]: { data: { chapters: [
      { id: "c2", name: "Chapter 1", number: 2 },
      { id: "c1", name: "Prologue", number: 1 },
    ] } },
  });
  const batches = [];
  const items = await tocNovelBuddy(
    "https://webnovelonline.com/novel/the_beginning_after_the_end",
    { emit: (batch) => batches.push(batch.map((i) => i.title)) }
  );
  assert.deepEqual(items.map((i) => i.title), ["Prologue", "Chapter 1"]);
  assert.deepEqual(batches, [["Prologue", "Chapter 1"]]); // emitted early, in order
  assert.ok(!requests.some((r) => r.url.includes("the_beginning")));
});

test("novelbuddy: premium/locked chapters are excluded, dupes dropped", async (t) => {
  mockSite(t, { [`${API}/titles/ab12/chapters`]: { data: { chapters: [
    { id: "c3", name: "Three", number: 3, is_premium: true },
    { id: "c2", name: "Two", number: 2 },
    { id: "c2", name: "Two again", number: 2 },
    { id: "c1", name: "One", number: 1, is_free: true },
  ] } } });
  assert.deepEqual(
    (await tocNovelBuddy("https://novelbuddy.me/titles/ab12-demo")).map((i) => i.title),
    ["One", "Two"]
  );
});

test("webnovelonline search: API hits become /novel/{slug} addresses", async (t) => {
  const { searchWebNovelOnline } = await import("../../src/search/webnovelonline.js");
  mockSite(t, {
    [`${API}/titles/search?q=demo%20book&page=1&limit=10`]: { success: true, data: { items: [
      { name: "Demo Book", slug: "demo-book", stats: { chapters_count: 42 }, authors: [{ name: "An Author" }] },
      { name: "No Slug" },
    ] } },
    [`${API}/titles/search?q=zzzzqqqq&page=1&limit=10`]: { success: true, data: { items: [] } },
  });
  assert.deepEqual(await searchWebNovelOnline("demo book"), [
    { title: "Demo Book", url: "https://webnovelonline.com/novel/demo-book", chapters: 42, author: "An Author", language: "", source: "" },
  ]);
  assert.deepEqual(await searchWebNovelOnline("zzzzqqqq"), []);
});
