import test from "node:test";
import assert from "node:assert/strict";
import { royalRoadFictionId, royalRoadParseChapters, royalRoadParseMeta } from "../../src/parsers/royalroad.js";
import { extractChapterFromHtml } from "../../src/fetch/generic.js";

// Synthetic fiction page in Royal Road's exact embedded markup
// (verified live 30 Dec 2026, Mother of Learning fiction 21220:
// window.chapters with 109 entries, rendered HTML links only 20).
const FICTION = `<html><head><title>Demo | Royal Road</title></head><body>
<script>
        window.paidChapterDisplay = "obfuscate";
        window.chapters = [{"id":301778,"volumeId":null,"title":"1. Good Morning Brother","slug":"1-good-morning-brother","date":"2018-10-28T21:34:43Z","order":0,"visible":1,"subscriptionTiers":null,"doesNotRollOver":false,"isUnlocked":true,"hiddenCount":null,"url":"/fiction/21220/mother-of-learning/chapter/301778/1-good-morning-brother"},{"id":999001,"volumeId":null,"title":"2. Paid Advance","slug":"2-paid-advance","date":"2018-10-29T21:34:43Z","order":1,"visible":1,"subscriptionTiers":[123],"doesNotRollOver":false,"isUnlocked":false,"hiddenCount":null,"url":"/fiction/21220/mother-of-learning/chapter/999001/2-paid-advance"},{"id":999002,"volumeId":null,"title":"3. Hidden","slug":"3-hidden","date":"2018-10-30T21:34:43Z","order":2,"visible":0,"subscriptionTiers":null,"doesNotRollOver":false,"isUnlocked":true,"hiddenCount":null,"url":"/fiction/21220/mother-of-learning/chapter/999002/3-hidden"},{"id":301781,"volumeId":null,"title":"4. Free Again","slug":"4-free-again","date":"2018-10-31T21:34:43Z","order":3,"visible":1,"subscriptionTiers":[],"doesNotRollOver":false,"isUnlocked":true,"hiddenCount":null,"url":"/fiction/21220/mother-of-learning/chapter/301781/4-free-again"}];
</script></body></html>`;

test("royalroad: fiction id from fiction and chapter URLs", () => {
  assert.equal(royalRoadFictionId("https://www.royalroad.com/fiction/21220/mother-of-learning"), "21220");
  assert.equal(
    royalRoadFictionId("https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/301778/1-good-morning-brother"),
    "21220"
  );
  assert.equal(royalRoadFictionId("https://www.royalroad.com/fictions/latest-updates"), null);
  assert.equal(royalRoadFictionId("https://example.com/fiction/21220"), null);
});

test("royalroad: TOC from window.chapters, paid/hidden excluded", () => {
  const items = royalRoadParseChapters(FICTION);
  assert.deepEqual(
    items.map((i) => i.title),
    ["1. Good Morning Brother", "4. Free Again"]
  );
  assert.equal(
    items[0].url,
    "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/301778/1-good-morning-brother"
  );
  assert.deepEqual(royalRoadParseChapters("<html>no list</html>"), []);
});

test("royalroad: chapter body from .chapter-inner.chapter-content", () => {
  const html = `<html><body><nav>menu junk</nav>
<div class="chapter-inner chapter-content"><p>Invented chapter prose, long enough to be a chapter.</p><p>Second paragraph.</p></div>
<div class="portlet">comments junk</div></body></html>`;
  const out = extractChapterFromHtml(html, "https://www.royalroad.com/fiction/chapter/301778", "royalroad", "");
  assert.match(out, /Invented chapter prose/);
  assert.doesNotMatch(out, /menu junk|comments junk/);
});

test("royalroad: meta from og tags + author profile", () => {
  const meta = royalRoadParseMeta(`<html><head><title>Demo Book | Royal Road</title>
<meta property="og:image" content="https://www.royalroadcdn.com/cover.jpg">
<meta property="og:description" content="A demo &amp; summary"></head>
<body><a href="/profile/123">demoauthor</a></body></html>`);
  assert.equal(meta.title, "Demo Book");
  assert.equal(meta.author, "demoauthor");
  assert.match(meta.cover, /cover\.jpg/);
  assert.equal(meta.description, "A demo & summary");
});

import { royalRoadParseChapterIds, royalRoadParseRssIds, royalRoadWaybackFresh, createWaybackLane } from "../../src/parsers/royalroad.js";

test("royalroad: Wayback freshness vs RSS ids", () => {
  assert.deepEqual(royalRoadParseChapterIds(FICTION), ["301778", "999001", "999002", "301781"]);
  const rss = `<rss><channel><item><guid isPermaLink="false">301781</guid></item><item><guid isPermaLink="false">301778</guid></item></channel></rss>`;
  assert.deepEqual(royalRoadParseRssIds(rss), ["301781", "301778"]);
  assert.equal(royalRoadWaybackFresh(["301778", "301781"], ["301781"]), true);
  assert.equal(royalRoadWaybackFresh(["301778"], ["301781"]), false);
  assert.equal(royalRoadWaybackFresh([], ["301781"]), false);
  assert.equal(royalRoadWaybackFresh(["301778"], []), false);
});

test("royalroad: wayback lane caps concurrency at 2 and spaces starts", async () => {
  const lane = createWaybackLane({ lanes: 2, gapMs: 30, cooldownMs: 50 });
  let active = 0, peak = 0; const starts = [];
  const job = () => lane(async () => {
    starts.push(Date.now()); active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 60)); active--; return true;
  });
  const t0 = Date.now();
  await Promise.all([job(), job(), job(), job()]);
  assert.equal(peak, 2);
  assert.ok(Date.now() - t0 < 200, "parallel lanes beat serial");
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 20, "starts spaced");
});

import { royalRoadParseRssItems, royalRoadMergeRssTail } from "../../src/parsers/royalroad.js";

test("royalroad: stale Wayback TOC merges contiguous RSS tail", () => {
  const rss = `<rss><channel>
<item><title>Book - Chapter 5</title><link>https://www.royalroad.com/fiction/chapter/105</link><guid isPermaLink="false">105</guid></item>
<item><title>Book - Chapter 4</title><link>https://www.royalroad.com/fiction/chapter/104</link><guid isPermaLink="false">104</guid></item>
<item><title>Book - Chapter 3</title><link>https://www.royalroad.com/fiction/chapter/103</link><guid isPermaLink="false">103</guid></item>
</channel></rss>`;
  const items = royalRoadParseRssItems(rss);
  assert.deepEqual(items.map((i) => i.id), ["105", "104", "103"]);
  // Snapshot ends at 103, RSS overlaps -> append 104, 105 in order.
  assert.deepEqual(
    royalRoadMergeRssTail(["101", "102", "103"], items).map((i) => i.url),
    ["https://www.royalroad.com/fiction/chapter/104", "https://www.royalroad.com/fiction/chapter/105"]
  );
  // No overlap (gap > RSS window) -> null, Firecrawl route.
  assert.equal(royalRoadMergeRssTail(["1", "2"], items), null);
  assert.equal(royalRoadMergeRssTail([], items), null);
  assert.equal(royalRoadMergeRssTail(["103"], []), null);
});

import { royalRoadApiParse } from "../../src/parsers/royalroad.js";

// API payload shape verified live 1 Jan 2027 (109082/21220/17731).
test("royalroad: API parse, paid/early/exclusive/hidden excluded", () => {
  const parsed = royalRoadApiParse({
    id: 21220, title: "Demo", slug: "demo",
    description: "<p>A &amp; B&nbsp;summary</p>",
    cover: "https://www.royalroadcdn.com/cover.webp", status: "Ongoing",
    authorInfo: { username: "demoauthor" },
    chapters: [
      { id: 12, title: "2. Free", isEarlyAccess: false, isUnlocked: true, isExclusiveChapter: false, visible: true, order: 1 },
      { id: 11, title: "1. Free", isEarlyAccess: false, isUnlocked: true, isExclusiveChapter: false, visible: true, order: 0 },
      { id: 13, title: "3. Early", isEarlyAccess: true, isUnlocked: false, isExclusiveChapter: false, visible: true, order: 2 },
      { id: 14, title: "4. Exclusive", isEarlyAccess: false, isUnlocked: true, isExclusiveChapter: true, visible: true, order: 3 },
      { id: 15, title: "5. Hidden", isEarlyAccess: false, isUnlocked: true, isExclusiveChapter: false, visible: false, order: 4 },
      { id: 16, title: "6. Locked", isEarlyAccess: false, isUnlocked: false, isExclusiveChapter: false, visible: true, order: 5 },
    ],
  });
  assert.deepEqual(parsed.items.map((i) => i.title), ["1. Free", "2. Free"]);
  assert.equal(parsed.items[0].url, "https://www.royalroad.com/fiction/chapter/11");
  assert.equal(parsed.totalChapters, 6);
  assert.equal(parsed.meta.author, "demoauthor");
  assert.equal(parsed.meta.description, "A & B summary");
  assert.equal(royalRoadApiParse(null), null);
  assert.equal(royalRoadApiParse({ chapters: "nope" }), null);
});

import { royalRoadIdentityCookie } from "../../src/firecrawlSession.js";
test("royalroad: identity cookie harvest keeps expiry, rejects session-only shape", () => {
  const exp = Math.floor(Date.now() / 1000) + 14 * 24 * 3600;
  const got = royalRoadIdentityCookie([
    { name: "other", value: "x", expires: exp },
    { name: ".AspNetCore.Identity.Application", value: "v", expires: exp },
  ]);
  assert.equal(got.cookie, ".AspNetCore.Identity.Application=v");
  assert.equal(got.expiresAt, exp * 1000);
  assert.equal(royalRoadIdentityCookie([{ name: ".AspNetCore.Identity.Application", value: "v", expires: -1 }]).expiresAt, 0);
  assert.deepEqual(royalRoadIdentityCookie([]), { cookie: "", expiresAt: 0 });
});

import { createOnceLoader } from "../../src/parsers/royalroad.js";
test("royalroad: stored-cookie load is shared by concurrent callers (MoL race)", async () => {
  let loads = 0, cookie = "";
  const load = createOnceLoader(async () => {
    loads++;
    await new Promise((r) => setTimeout(r, 30));
    cookie = "session";
  });
  // Meta + TOC race: second caller must wait for the cookie, not
  // proceed cookieless into the Cloudflare 403 / slow fallback.
  const seen = [];
  await Promise.all([load().then(() => seen.push(cookie)), load().then(() => seen.push(cookie))]);
  assert.equal(loads, 1);
  assert.deepEqual(seen, ["session", "session"]);
  await load();
  assert.equal(loads, 1, "once per process");
});
