// Contract harness for the TocSink / shared-crawl reader auto-adapt layer.
// Offline, invented fixtures only. Run: node --test test_toc_stream.js
import test from "node:test";
import assert from "node:assert/strict";
import { createTocSink, createTocCrawlCache } from "./src/tocStream.js";
import { recordTocTiming, telemetryTotals } from "./src/telemetry.js";

const ch = (n) => ({ url: `https://example.test/book/chapter-${n}`, title: `Chapter ${n}` });
const page = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ch(from + i));

test("ctx-ignoring parser: wrapper emits once at end, finish completes", () => {
  const batches = [];
  const sink = createTocSink({ emit: (items) => batches.push(items), mode: "reader" });
  const list = page(1, 5); // parser never touched sink.ctx
  const out = sink.finish(list);
  assert.equal(out, list);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].map((c) => c.title), list.map((c) => c.title));
  assert.equal(sink.state.complete, true);
  assert.equal(sink.state.total, 5);
  assert.notEqual(sink.state.firstBatchMs, null);
});

test("emit order preserved and deduped by URL across batches", () => {
  const batches = [];
  const sink = createTocSink({ emit: (items) => batches.push(items.map((c) => c.url)) });
  sink.ctx.emit(page(1, 3), { pagesDone: 1, pagesTotal: 3 });
  sink.ctx.emit([...page(3, 5)], { pagesDone: 2, pagesTotal: 3 }); // ch3 repeats
  sink.finish(page(1, 7));
  const flat = batches.flat();
  assert.deepEqual(flat, page(1, 7).map((c) => c.url));
  assert.equal(new Set(flat).size, 7);
  assert.equal(sink.state.emitted, 7);
  assert.equal(sink.state.total, 7);
});

test("incomplete after partial emits is failure, never partial-complete", () => {
  const sink = createTocSink({ emit: () => {} });
  sink.ctx.emit(page(1, 10), { pagesDone: 1, pagesTotal: 4 });
  const err = new Error("Incomplete chapter list: 1 of 4 pages could not be loaded");
  sink.fail(err);
  assert.equal(sink.state.complete, false);
  assert.equal(sink.state.total, null);
  assert.equal(sink.state.error, err);
  // No further emits are accepted after failure.
  assert.deepEqual(sink.ctx.emit(page(11, 12)), []);
});

test("aborted signal suppresses emits (race loser)", () => {
  const ctrl = new AbortController();
  const batches = [];
  const sink = createTocSink({ emit: (i) => batches.push(i), signal: ctrl.signal });
  sink.ctx.emit(page(1, 2));
  ctrl.abort();
  sink.ctx.emit(page(3, 4));
  assert.equal(batches.length, 1);
});

test("shared crawl: late subscriber replays batches, converter waits for done complete", async () => {
  const cache = createTocCrawlCache();
  let release;
  const gate = new Promise((r) => { release = r; });
  const crawl = cache.get("book", async (emit) => {
    emit(page(1, 3), { pagesDone: 1, pagesTotal: 2 });
    await gate;
    emit(page(4, 6), { pagesDone: 2, pagesTotal: 2 });
    return { chapters: page(1, 6), meta: { title: "Fixture" } };
  });
  // Same key joins the same crawl (reader + converter share one crawl).
  assert.equal(cache.get("book", async () => { throw new Error("must not run"); }), crawl);
  const frames = [];
  cache.subscribe(crawl, (f) => frames.push(f));
  // Replay delivered the first batch synchronously; not complete yet.
  assert.equal(frames.filter((f) => f.type === "chapters").length, 1);
  assert.equal(crawl.complete, false);
  release();
  const result = await crawl.promise;
  assert.equal(result.chapters.length, 6);
  const done = frames.find((f) => f.type === "done");
  assert.deepEqual({ total: done.total, complete: done.complete }, { total: 6, complete: true });
  assert.ok(frames.some((f) => f.type === "meta" && f.title === "Fixture"));
  // Settled crawl replays terminal frame to a new subscriber.
  const late = [];
  cache.subscribe(crawl, (f) => late.push(f));
  assert.equal(late.at(-1).type, "done");
  assert.equal(late.at(-1).complete, true);
});

test("shared crawl failure: error + done complete:false, promise rejects", async () => {
  const cache = createTocCrawlCache();
  const crawl = cache.get("bad", async (emit) => {
    emit(page(1, 2), { pagesDone: 1, pagesTotal: 9 });
    throw new Error("Incomplete chapter list: pages could not be loaded");
  });
  const frames = [];
  cache.subscribe(crawl, (f) => frames.push(f));
  await assert.rejects(crawl.promise, /Incomplete/);
  assert.equal(crawl.complete, false);
  const done = frames.find((f) => f.type === "done");
  assert.equal(done.complete, false);
  assert.equal(done.total, null);
  assert.ok(frames.some((f) => f.type === "error"));
});

test("telemetry timing aggregates tocMs/firstBatchMs/readerOutcome", () => {
  const before = { ...telemetryTotals.tocTiming };
  const outcomesBefore = telemetryTotals.readerOutcome.server || 0;
  recordTocTiming({ host: "example.test", tocMs: 1200, firstBatchMs: 300, pages: 4, mode: "reader", readerOutcome: "server", complete: true, chapters: 100 });
  assert.equal(telemetryTotals.tocTiming.crawls, before.crawls + 1);
  assert.equal(telemetryTotals.tocTiming.complete, before.complete + 1);
  assert.equal(telemetryTotals.tocTiming.firstBatchCount, before.firstBatchCount + 1);
  assert.equal(telemetryTotals.readerOutcome.server, outcomesBefore + 1);
});
