// TocSink contract + shared TOC crawl cache (reader auto-adapt, 1 Jan 2027).
//
// A TOC parser may ignore ctx entirely: fetchChapterLinks then emits the
// whole list once at the end. A parser that knows its pages may call
// ctx.emit(items, meta?) per completed page-batch, in book order; the sink
// dedupes by URL and preserves emit order. Completeness is explicit and
// separate from batches: only finish() (the parser returned its full list)
// marks a crawl complete. A parser that emitted some batches and then
// throws (e.g. incompleteError for a failed page) leaves the crawl FAILED,
// never "partial but usable" — the converter must wait for done
// {total, complete:true} and discard batches from a failed crawl
// (never-ship-short). The reader may open on the first batch, labelled
// loading-rest until done arrives.

/**
 * Wrap a caller's emit into a deduping, order-preserving sink.
 * ctx: { emit?, signal?, mode?: 'reader'|'convert', deadlineMs? }
 * Returns { ctx, emit, finish, fail, state } where ctx is what parsers get.
 */
export function createTocSink(ctx = {}) {
  const startedAt = Date.now();
  const seen = new Set();
  const state = {
    mode: ctx.mode === "reader" ? "reader" : "convert",
    deadlineMs: Number(ctx.deadlineMs) > 0 ? Number(ctx.deadlineMs) : null,
    emitted: 0,
    batches: 0,
    pages: 0,
    firstBatchMs: null,
    complete: false,
    total: null,
    error: null,
    startedAt,
  };
  const emit = (items, meta = {}) => {
    if (state.complete || state.error) return [];
    if (ctx.signal?.aborted) return [];
    const fresh = [];
    for (const item of Array.isArray(items) ? items : []) {
      const url = String(item?.url || "");
      if (!url || seen.has(url)) continue;
      seen.add(url);
      fresh.push(item);
    }
    if (meta && Number(meta.pagesDone) > 0) state.pages = Math.max(state.pages, Number(meta.pagesDone));
    else if (fresh.length) state.pages += 1;
    if (!fresh.length) return fresh;
    if (state.firstBatchMs === null) state.firstBatchMs = Date.now() - startedAt;
    state.emitted += fresh.length;
    state.batches += 1;
    try { ctx.emit?.(fresh, { ...meta, emitted: state.emitted }); } catch { /* a dead subscriber never breaks the crawl */ }
    return fresh;
  };
  // The parser returned its full list: emit whatever it had not emitted yet
  // (all of it, for ctx-ignoring parsers), then mark complete. The returned
  // list is authoritative for order/total; batches are only a preview.
  const finish = (items) => {
    const list = Array.isArray(items) ? items : [];
    emit(list);
    state.complete = true;
    state.total = list.length;
    return list;
  };
  const fail = (error) => {
    state.error = error || new Error("TOC crawl failed");
    state.complete = false;
    return state.error;
  };
  const parserCtx = {
    emit,
    signal: ctx.signal,
    mode: state.mode,
    deadlineMs: state.deadlineMs,
  };
  return { ctx: parserCtx, emit, finish, fail, state };
}

/**
 * One crawl per key, shared by every subscriber (reader + converter on the
 * same book share one crawl; the converter just waits for done). A late
 * subscriber replays batches already emitted, then receives live ones.
 * Reuse: a running crawl is always shared; a finished one for reuseMs from
 * completion; a failed one only briefly (fallback re-ask, not masking).
 *
 * run(emit, signal) must resolve {chapters, meta} only when the TOC is
 * complete, and reject otherwise (incomplete stays an error, never a
 * partial result). Subscribers get frames:
 *   {type:'chapters', items} | {type:'meta', ...} | {type:'progress',...}
 *   | {type:'done', total, complete:true} | {type:'error', message, complete:false}
 */
export function createTocCrawlCache({ reuseMs = 60_000, failReuseMs = 10_000, maxEntries = 50 } = {}) {
  const cache = new Map(); // key -> crawl
  function get(key, run) {
    const hit = cache.get(key);
    if (hit && (!hit.settled || Date.now() - hit.settledAt < (hit.error ? failReuseMs : reuseMs))) return hit;
    const crawl = {
      key,
      batches: [],       // replay log: chapter batches in emit order
      meta: null,
      subscribers: new Set(),
      settled: false,
      settledAt: 0,
      complete: false,
      total: null,
      error: null,
      result: null,
      promise: null,
      controller: new AbortController(),
      stats: { startedAt: Date.now(), firstBatchMs: null, tocMs: null, pages: 0, batches: 0 },
    };
    const publish = (frame) => {
      for (const sub of [...crawl.subscribers]) {
        try { sub(frame); } catch { crawl.subscribers.delete(sub); }
      }
    };
    const emit = (items, meta = {}) => {
      if (!items?.length) return;
      if (crawl.stats.firstBatchMs === null) crawl.stats.firstBatchMs = Date.now() - crawl.stats.startedAt;
      crawl.stats.batches += 1;
      if (Number(meta.pagesDone) > 0) crawl.stats.pages = Math.max(crawl.stats.pages, Number(meta.pagesDone));
      else crawl.stats.pages += 1;
      crawl.batches.push(items);
      publish({ type: "chapters", items });
      publish({ type: "progress", pagesDone: crawl.stats.pages, pagesTotal: meta.pagesTotal ?? null, emitted: crawl.batches.reduce((n, b) => n + b.length, 0) });
    };
    crawl.promise = (async () => {
      try {
        const result = await run(emit, crawl.controller.signal, (meta) => {
          if (meta && !crawl.meta) { crawl.meta = meta; publish({ type: "meta", ...meta }); }
        });
        crawl.result = result;
        crawl.complete = true;
        crawl.total = result?.chapters?.length ?? 0;
        // Meta may resolve after chapters; deliver before done.
        if (result?.meta && !crawl.meta) { crawl.meta = result.meta; publish({ type: "meta", ...result.meta }); }
        publish({ type: "done", total: crawl.total, complete: true });
        return result;
      } catch (e) {
        crawl.error = e;
        crawl.complete = false;
        publish({ type: "error", message: e?.message || String(e), complete: false });
        publish({ type: "done", total: null, complete: false });
        throw e;
      } finally {
        crawl.settled = true;
        crawl.settledAt = Date.now();
        crawl.stats.tocMs = crawl.settledAt - crawl.stats.startedAt;
        crawl.subscribers.clear();
      }
    })();
    // Subscribers learn via frames; promise awaiters still see rejection.
    crawl.promise.catch(() => {});
    cache.set(key, crawl);
    if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    return crawl;
  }
  /** Subscribe: replay batches/meta (and terminal frame) then live frames. Returns unsubscribe. */
  function subscribe(crawl, onFrame) {
    for (const items of crawl.batches) onFrame({ type: "chapters", items });
    if (crawl.meta) onFrame({ type: "meta", ...crawl.meta });
    if (crawl.settled) {
      if (crawl.error) onFrame({ type: "error", message: crawl.error?.message || String(crawl.error), complete: false });
      onFrame({ type: "done", total: crawl.complete ? crawl.total : null, complete: crawl.complete });
      return () => {};
    }
    crawl.subscribers.add(onFrame);
    return () => crawl.subscribers.delete(onFrame);
  }
  return { get, subscribe, _cache: cache };
}
