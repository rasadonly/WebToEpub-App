import test from "node:test";
import assert from "node:assert/strict";
import { CF_WORKER, DIRECT, LOVABLE, pacedDurationMs, pacedGet, pacedSite } from "./src/fetch/paced.js";
import { smartGetText } from "./src/fetch/http.js";
import { fetchChapterContent } from "./src/fetcher.js";
import { mockSite, prose, textOf } from "./test/parsers/_harness.js";

const API = "https://noveli.to/api/x";
const PAGE = "https://novelphoenix.com/novel/demo/chapter-1";
const wall = () => new Response("<title>Too many requests</title>", { status: 429, headers: { "retry-after": "10" } });
const proxyWall = () => new Response("<h1>Blocked by anti-bot protection</h1>", { status: 502 });
// Lets the shared allowance of the previous test run out (waits run 50x faster).
const settle = () => new Promise((r) => setTimeout(r, 12_000));

test("paced: knows its sites and how long a book takes", () => {
  assert.ok(pacedSite("www.noveli.to") && pacedSite("novelphoenix.com"));
  assert.equal(pacedSite("notnoveli.to"), null);
  assert.equal(pacedDurationMs("noveli.to", 600), 1_050_000);
  assert.equal(pacedDurationMs("example.com", 600), 0);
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
