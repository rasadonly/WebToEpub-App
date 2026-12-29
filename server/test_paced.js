import test from "node:test";
import assert from "node:assert/strict";
import { CF_WORKER, DIRECT, LOVABLE, pacedGet, pacedSite } from "./src/fetch/paced.js";
import { looksLikeChallenge, smartGetText } from "./src/fetch/http.js";
import { fetchChapterContent } from "./src/fetcher.js";
import { mockSite, prose, textOf } from "./test/parsers/_harness.js";

const API = "https://noveli.to/api/x";
const PAGE = "https://novelphoenix.com/novel/demo/chapter-1";
const wall = () => new Response("<title>Too many requests</title>", { status: 429, headers: { "retry-after": "10" } });
const proxyWall = () => new Response("<h1>Blocked by anti-bot protection</h1>", { status: 502 });
// Lets the shared allowance of the previous test run out (waits run 50x faster).
const settle = () => new Promise((r) => setTimeout(r, 12_000));

test("paced: knows its sites", () => {
  assert.ok(pacedSite("www.noveli.to") && pacedSite("novelphoenix.com"));
  assert.equal(pacedSite("notnoveli.to"), null);
});

test("paced: never sends more than the allowance in one window", async (t) => {
  const sent = [];
  mockSite(t, { [API]: () => { sent.push(performance.now()); return { ok: 1 }; } });
  await pacedGet(API); // the first call loads code and is slow to leave
  await settle();
  sent.length = 0;
  await Promise.all(Array.from({ length: 20 }, () => pacedGet(API)));
  assert.equal(sent.length, 20);
  const windowMs = 10_500 / 50;
  for (let i = 6; i < sent.length; i++) assert.ok(sent[i] - sent[i - 6] >= windowMs - 40, `request ${i} came too soon`);
  await settle();
});

test("paced: every request caught in a block is retried after it, none is lost", async (t) => {
  let blockedUntil = 0;
  let count = 0;
  mockSite(t, { [API]: () => {
    if (performance.now() < blockedUntil) return proxyWall();
    if (++count === 4) { blockedUntil = performance.now() + 10_000 / 50; return wall(); }
    return { ok: 1 };
  } });
  const all = await Promise.all(Array.from({ length: 15 }, () => pacedGet(API, { parse: JSON.parse })));
  assert.equal(all.length, 15);
  assert.ok(all.every((a) => a.ok === 1));
  await settle();
});

test("paced: a site that stays blocked is reported as blocked", async (t) => {
  const requests = mockSite(t, { [API]: wall });
  await assert.rejects(pacedGet(API), (e) => e.blocked === true);
  assert.equal(requests.length, 6); // escalating rests wait a long wall out
  await settle();
});

test("paced: a refused route is replaced and the working one is remembered", async (t) => {
  mockSite(t, {});
  const used = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    used.push(String(url).split("?")[0]);
    return String(url).startsWith(CF_WORKER) ? new Response("no", { status: 403 }) : new Response("fine");
  });
  const routes = [CF_WORKER, LOVABLE, DIRECT];
  assert.equal(await pacedGet(API, { routes }), "fine");
  assert.equal(await pacedGet(API, { routes }), "fine");
  assert.deepEqual(used.map((u) => u.includes("loveable")), [false, true, true]);
  await settle();
});

test("paced: a missing page is a 404, not a block", async (t) => {
  mockSite(t, {});
  await assert.rejects(pacedGet(API), (e) => e.status === 404 && !e.blocked);
  await settle();
});

test("paced: story text that mentions a turnstile is not a block", async (t) => {
  mockSite(t, { [API]: { text: "She jumped the turnstile." } });
  assert.match(await pacedGet(API), /turnstile/);
  await settle();
});

test("paced: the ordinary fetch and the chapter reader use the allowance too", async (t) => {
  let calls = 0;
  mockSite(t, { [PAGE]: () => (++calls === 1 ? wall() : `<title>Demo</title><div id="content">${prose("Phoenix")}</div>`) });
  assert.match(textOf(await fetchChapterContent(PAGE)), /^Phoenix line 1 .*Phoenix line 12 /);
  assert.equal(calls, 2);
  assert.match(await smartGetText(PAGE, 5000, 12000, { urgent: true }), /Phoenix line 1/);
});

test("paced: a site that answers and then blocks is slowed down, and no chapter is lost", async (t) => {
  await settle();
  const site = "https://bursty.example.com";
  let recent = [];
  mockSite(t, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${site}/${i}`, () => {
    const now = performance.now();
    recent = recent.filter((at) => now - at < 10_000 / 50);
    recent.push(now);
    return recent.length > 12 ? new Response("<title>Just a moment...</title>", { status: 403 }) : `<p>${prose(`Page${i}`)}</p>`;
  }])));
  assert.equal(pacedSite("bursty.example.com"), null);
  await smartGetText(`${site}/0`);
  const all = await Promise.all(Array.from({ length: 30 }, (_, i) => smartGetText(`${site}/${i}`, 7000, 75000)));
  assert.ok(all.every((text, i) => text.includes(`Page${i} line 1`)));
  assert.ok(pacedSite("bursty.example.com"));
});

test("paced: a site that never answered is reported as blocked at once", async (t) => {
  mockSite(t, { "https://shut.example.com/1": () => new Response("<title>Just a moment...</title>", { status: 403 }) });
  await assert.rejects(smartGetText("https://shut.example.com/1", 7000, 75000), (e) => e.blocked === true);
  assert.equal(pacedSite("shut.example.com"), null);
});

const plain429 = () => new Response("Too Many Requests", { status: 429, headers: { "content-type": "text/plain" } });

test("paced: a plain 429 teaches pacing, and a CF host is paced without the dead direct route", async (t) => {
  let walls = 0;
  mockSite(t, {
    "https://novgo.net/0": `<p>${prose("NovGo")}</p>`,
    // No challenge markers at all: 5 routes in the ordinary sweep, then
    // both paced proxy routes, then the wall lifts during the rest.
    "https://novgo.net/1": () => (++walls <= 7 ? plain429() : `<p>${prose("NovGoNext")}</p>`),
  });
  assert.equal(pacedSite("novgo.net"), null);
  await smartGetText("https://novgo.net/0", 7000, 75000);
  assert.match(await smartGetText("https://novgo.net/1", 7000, 75000), /NovGoNext line 1/);
  assert.deepEqual(pacedSite("novgo.net")?.routes, [CF_WORKER, LOVABLE]);
});

test("paced: a Cloudflare Error 1015 page is a challenge and teaches pacing", async (t) => {
  assert.equal(looksLikeChallenge("<title>Error 1015</title>You are being rate limited"), true);
  assert.equal(looksLikeChallenge("<title>Chapter 1015</title>She climbed the stairs."), false);
  // ranovel.com reload interstitial (2026-12-29)
  assert.equal(looksLikeChallenge("<title>One moment, please...</title>"), true);
  assert.equal(looksLikeChallenge("<title>One Moment in Time</title>She waited."), false);
  let walls = 0;
  const wall1015 = () => new Response(
    "<html><head><title>Error 1015</title></head><body>You are being rate limited</body></html>",
    { status: 403, headers: { "content-type": "text/html" } }
  );
  mockSite(t, {
    "https://ratelimited.example.com/0": `<p>${prose("Limited")}</p>`,
    "https://ratelimited.example.com/1": () => (++walls <= 8 ? wall1015() : `<p>${prose("LimitedNext")}</p>`),
  });
  await smartGetText("https://ratelimited.example.com/0", 7000, 75000);
  assert.match(await smartGetText("https://ratelimited.example.com/1", 7000, 75000), /LimitedNext line 1/);
  assert.ok(pacedSite("ratelimited.example.com"));
});

test("paced: exhausting the walls keeps the learned pacing and recovers, no hopeless ban", async (t) => {
  let mode = "ok";
  let walls = 0;
  mockSite(t, {
    "https://walled.example.com/0": `<p>${prose("Walled")}</p>`,
    "https://walled.example.com/1": () => (mode === "wall" && ++walls <= 7 ? plain429() : `<p>${prose("WalledNext")}</p>`),
    "https://walled.example.com/2": () => (mode === "wall" ? plain429() : `<p>${prose("WalledBack")}</p>`),
  });
  await smartGetText("https://walled.example.com/0", 7000, 75000);
  mode = "wall";
  assert.match(await smartGetText("https://walled.example.com/1", 7000, 75000), /WalledNext line 1/);
  assert.ok(pacedSite("walled.example.com"));
  // The wall now outlasts every escalating rest: still blocked, but the
  // pacing must survive for the retry instead of being forgotten/banned.
  await assert.rejects(smartGetText("https://walled.example.com/2", 7000, 75000), (e) => e.blocked === true);
  assert.ok(pacedSite("walled.example.com"), "learned pacing forgotten after wall exhaustion");
  mode = "ok";
  assert.match(await pacedGet("https://walled.example.com/2"), /WalledBack line 1/);
  assert.ok(pacedSite("walled.example.com"));
});
