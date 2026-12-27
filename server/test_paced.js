import test from "node:test";
import assert from "node:assert/strict";
import { CF_WORKER, DIRECT, LOVABLE, pacedGet, pacedSite } from "./src/fetch/paced.js";
import { smartGetText } from "./src/fetch/http.js";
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
  assert.equal(requests.length, 5);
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
