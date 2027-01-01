// tocPaginated contract (reader auto-adapt Phase 2, 1 Jan 2027).
import test from "node:test";
import assert from "node:assert/strict";
import { tocPaginated } from "./src/fetch/http.js";

const items = (page, n = 2) => Array.from({ length: n }, (_, i) => ({ url: `https://x.example/${page}-${i}`, title: `${page}-${i}` }));
const collect = (raw) => raw;
const fast = { retryDelayMs: 0, collect };

test("known total: parallel, ordered emit, first page first", async () => {
  const emitted = [];
  const ctx = { emit: (batch) => emitted.push(...batch.map((i) => i.url)) };
  const out = await tocPaginated({
    ...fast, ctx, firstItems: items(1), totalPages: 5,
    loadPage: async (p) => { await new Promise((r) => setTimeout(r, (6 - p) * 5)); return items(p); },
  });
  assert.equal(out.length, 10);
  assert.deepEqual(emitted, out.map((i) => i.url)); // emit order == reading order despite reverse completion
});

test("known total: failed page retried once, then incomplete — never partial", async () => {
  let tries = 0;
  await assert.rejects(tocPaginated({
    ...fast, firstItems: items(1), totalPages: 3,
    loadPage: async (p) => { if (p === 2) { tries++; throw new Error("down"); } return items(p); },
  }), /^Error: Incomplete chapter list: 1 of 2 pages/);
  assert.equal(tries, 2);
});

test("known total: empty page inside stated total is incomplete", async () => {
  await assert.rejects(tocPaginated({
    ...fast, firstItems: items(1), totalPages: 3,
    loadPage: async (p) => (p === 2 ? [] : items(p)),
  }), /page 2 came back empty/);
});

test("unknown total: speculative batches stop at first empty page, past-end discarded", async () => {
  const loaded = [];
  const out = await tocPaginated({
    ...fast, firstItems: items(1), concurrency: 4,
    loadPage: async (p) => { loaded.push(p); return p <= 3 ? items(p) : p === 4 ? [] : items(p); },
  });
  assert.equal(out.length, 6); // pages 1-3 only; speculative 5 discarded
  assert.ok(Math.max(...loaded) <= 5);
});

test("unknown total: short page (pageSize) ends the crawl", async () => {
  const out = await tocPaginated({
    ...fast, firstItems: items(1, 10), pageSize: 10, concurrency: 2,
    loadPage: async (p) => items(p, p === 2 ? 10 : 3),
  });
  assert.equal(out.length, 23);
});

test("unknown total: failure before the end is incomplete, past the end ignored", async () => {
  await assert.rejects(tocPaginated({
    ...fast, firstItems: items(1), concurrency: 2,
    loadPage: async (p) => { if (p === 2) throw new Error("down"); return items(p); },
  }), /Incomplete/);
  const out = await tocPaginated({
    ...fast, firstItems: items(1), concurrency: 4,
    loadPage: async (p) => { if (p === 3) return []; if (p > 3) throw new Error("past end"); return items(p); },
  });
  assert.equal(out.length, 4);
});

test("paced host is capped to one lane", async () => {
  let active = 0, peak = 0;
  await tocPaginated({
    ...fast, host: "noveli.to", firstItems: items(1), totalPages: 6, concurrency: 8,
    loadPage: async (p) => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; return items(p); },
  });
  assert.equal(peak, 1);
});

test("dedupe by url; dedupe:false keeps repeats for caller merge", async () => {
  const dup = [{ url: "https://x.example/a", title: "A" }];
  const a = await tocPaginated({ ...fast, firstItems: dup, totalPages: 2, loadPage: async () => dup });
  assert.equal(a.length, 1);
  const b = await tocPaginated({ ...fast, firstItems: dup, totalPages: 2, dedupe: false, loadPage: async () => dup });
  assert.equal(b.length, 2);
});
