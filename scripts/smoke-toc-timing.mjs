#!/usr/bin/env node
// Big-book TOC timing smoke (reader auto-adapt Phase 3): one known big book
// per parser family, sampled — not all 408. Measures first-batch latency
// (reader opens) and complete TOC count/time (converter never-short).
// Usage: node scripts/smoke-toc-timing.mjs [baseUrl] [url ...]
// Default base: https://linktoepub-backend.herokuapp.com (override for local).
const base = (process.argv[2] && /^https?:\/\//.test(process.argv[2]) ? process.argv[2] : "https://linktoepub-backend.herokuapp.com").replace(/\/$/, "");
const urls = process.argv.slice(3).filter((a) => /^https?:\/\//.test(a));
const BOOKS = urls.length ? urls : [
  "https://novelfull.net/monster-paradise.html", // paginated ajax, ~1935 ch
];
let failed = 0;
for (const url of BOOKS) {
  const started = Date.now();
  let firstBatchMs = null, chapters = 0, done = null, meta = {};
  try {
    const r = await fetch(`${base}/api/toc/stream?mode=reader&url=${encodeURIComponent(url)}`);
    if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done: eof, value } = await reader.read();
      if (eof) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n"); buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const obj = JSON.parse(line);
        if (obj.type === "chapters") {
          if (firstBatchMs === null) firstBatchMs = Date.now() - started;
          chapters += obj.items?.length || 0;
        } else if (obj.type === "meta") meta = obj;
        else if (obj.type === "done") done = obj;
        else if (obj.type === "error") throw new Error(obj.message);
      }
    }
    const tocMs = Date.now() - started;
    const ok = done?.complete === true && chapters === done.total && chapters > 0;
    if (!ok) failed++;
    console.log(JSON.stringify({ url, title: meta.title || null, firstBatchMs, tocMs, chapters, doneTotal: done?.total ?? null, complete: done?.complete === true, ok }));
  } catch (e) {
    failed++;
    console.log(JSON.stringify({ url, firstBatchMs, tocMs: Date.now() - started, chapters, complete: false, ok: false, error: e.message }));
  }
}
process.exit(failed ? 1 : 0);
