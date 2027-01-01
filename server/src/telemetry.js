// Fallback telemetry (26 Dec 2026): which layer wins/fails per job, so
// parser reliability is measured, not inferred. Privacy-safe by design:
// host + layer names + counts only — never URLs, titles, or chapter text.
// Every recorder is guarded: telemetry must never throw into a job path.
import { AsyncLocalStorage } from "node:async_hooks";

const als = new AsyncLocalStorage();

// Process-lifetime aggregates (reset on restart; per-job records persist
// in job state). Keys are layer/route names from the fixed taxonomy below.
export const telemetryTotals = {
  toc: {}, // custom|config|generic|heuristic|ai|madara|single-page|firecrawl|none
  content: {}, // custom-body|config|generic|ai|density|weak|firecrawl|failed
  fetch: {}, // direct|proxy|peer|stealth|firecrawl
  jobs: {}, // done|error|cancelled
  // Reader auto-adapt (1 Jan 2027): TOC timing/outcome aggregates so slow
  // reader hosts are found by measurement, not complaint. Host+counts only.
  tocTiming: { crawls: 0, complete: 0, failed: 0, tocMsTotal: 0, firstBatchMsTotal: 0, firstBatchCount: 0, slowFirstBatch: 0 },
  readerOutcome: {}, // server|plugin-race|failed
};

function bump(map, key) {
  try {
    if (key) map[key] = (map[key] || 0) + 1;
  } catch { /* never throw */ }
}

export function newJobTelemetry(host) {
  return {
    host: String(host || ""),
    tocLayer: null,
    tocChapters: 0,
    tocMs: null,
    firstBatchMs: null,
    tocPages: 0,
    tocMode: null,
    readerOutcome: null,
    tocAiFilter: false,
    content: {},
    fetch: {},
  };
}

/** Run fn inside a per-job telemetry context (concurrent jobs stay separate). */
export function withJobTelemetry(ctx, fn) {
  return als.run(ctx, fn);
}

export function recordToc(layer, chapters) {
  try {
    bump(telemetryTotals.toc, layer);
    const ctx = als.getStore();
    if (ctx) {
      ctx.tocLayer = layer;
      ctx.tocChapters = chapters || 0;
    } else {
      // Standalone TOC request (no job): one structured line.
      console.log("[telemetry]", JSON.stringify({ kind: "toc", layer, chapters: chapters || 0 }));
    }
  } catch { /* never throw */ }
}

/** Per-crawl TOC timing: tocMs/firstBatchMs/pages/mode/readerOutcome.
 *  mode: reader|convert; readerOutcome: server|plugin-race|failed|null. */
export function recordTocTiming({ host = "", tocMs = null, firstBatchMs = null, pages = 0, mode = null, readerOutcome = null, complete = null, chapters = 0 } = {}) {
  try {
    const t = telemetryTotals.tocTiming;
    t.crawls += 1;
    if (complete === true) t.complete += 1;
    if (complete === false) t.failed += 1;
    if (Number.isFinite(tocMs)) t.tocMsTotal += tocMs;
    if (Number.isFinite(firstBatchMs)) {
      t.firstBatchMsTotal += firstBatchMs;
      t.firstBatchCount += 1;
      if (firstBatchMs > 10_000) t.slowFirstBatch += 1;
    }
    if (readerOutcome) bump(telemetryTotals.readerOutcome, readerOutcome);
    const ctx = als.getStore();
    if (ctx) {
      if (Number.isFinite(tocMs)) ctx.tocMs = tocMs;
      if (Number.isFinite(firstBatchMs)) ctx.firstBatchMs = firstBatchMs;
      if (pages) ctx.tocPages = pages;
      if (mode) ctx.tocMode = mode;
      if (readerOutcome) ctx.readerOutcome = readerOutcome;
    } else {
      console.log("[telemetry]", JSON.stringify({
        kind: "toc-timing", host: String(host || ""), tocMs, firstBatchMs,
        pages: pages || 0, mode, readerOutcome, complete, chapters: chapters || 0,
      }));
    }
  } catch { /* never throw */ }
}

export function recordTocAiFilter() {
  try {
    const ctx = als.getStore();
    if (ctx) ctx.tocAiFilter = true;
  } catch { /* never throw */ }
}

export function recordContent(layer) {
  try {
    bump(telemetryTotals.content, layer);
    const ctx = als.getStore();
    if (ctx) bump(ctx.content, layer);
  } catch { /* never throw */ }
}

export function recordFetch(route) {
  try {
    bump(telemetryTotals.fetch, route);
    const ctx = als.getStore();
    if (ctx) bump(ctx.fetch, route);
  } catch { /* never throw */ }
}

/** Attach summary to job + emit one structured log line. Guarded. */
export function finishJobTelemetry(job, ctx, status) {
  try {
    bump(telemetryTotals.jobs, status);
    if (ctx) job.telemetry = ctx;
    console.log("[telemetry]", JSON.stringify({
      kind: "job",
      status,
      host: ctx?.host || "",
      tocLayer: ctx?.tocLayer || null,
      tocChapters: ctx?.tocChapters || 0,
      tocMs: ctx?.tocMs ?? null,
      firstBatchMs: ctx?.firstBatchMs ?? null,
      tocPages: ctx?.tocPages || 0,
      tocMode: ctx?.tocMode || null,
      readerOutcome: ctx?.readerOutcome || null,
      tocAiFilter: !!ctx?.tocAiFilter,
      content: ctx?.content || {},
      fetch: ctx?.fetch || {},
      completed: job.completed || 0,
      failed: job.failed || 0,
    }));
  } catch { /* never throw */ }
}
