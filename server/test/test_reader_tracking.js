import test from "node:test";
import assert from "node:assert/strict";
import {
  createReaderTrackingStore,
  normaliseReaderEvent,
  hashVisitorId,
  readerSummary,
  READER_GOAL_UNIQUE,
} from "../src/readerTracking.js";

// In-memory PostgREST mock honouring the reader RPC contracts:
// record_reader_event upserts (visitor_hash, host) counts;
// reader_tracking_summary aggregates distinct hashes + totals.
function mockDb() {
  const rows = new Map(); // `${hash}|${host}` -> { opens, chapters }
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    const reply = (data, status = 200) => ({
      ok: status < 300, status, text: async () => JSON.stringify(data),
    });
    if (u.pathname.endsWith("/rpc/record_reader_event")) {
      const { p_visitor_hash, p_event, p_host } = JSON.parse(init.body);
      const key = `${p_visitor_hash}|${p_host}`;
      const row = rows.get(key) || { opens: 0, chapters: 0 };
      if (p_event === "open") row.opens += 1; else row.chapters += 1;
      rows.set(key, row);
      return reply(null);
    }
    if (u.pathname.endsWith("/rpc/reader_tracking_summary")) {
      const hashes = new Set([...rows.keys()].map((k) => k.split("|")[0]));
      let opens = 0, chapters = 0;
      const perHost = new Map();
      for (const [key, row] of rows) {
        const host = key.split("|")[1];
        opens += row.opens; chapters += row.chapters;
        const h = perHost.get(host) || { host, unique_readers: 0, opens: 0, chapters: 0 };
        h.unique_readers += 1; h.opens += row.opens; h.chapters += row.chapters;
        perHost.set(host, h);
      }
      return reply({
        unique_readers: hashes.size, opens, chapters,
        by_host: [...perHost.values()].sort((a, b) => b.unique_readers - a.unique_readers),
      });
    }
    return reply({ message: "not found" }, 404);
  };
  const mk = () => createReaderTrackingStore({
    url: "https://example.supabase.co", serviceKey: "svc-test", fetchImpl, summaryCacheMs: 0,
  });
  return { mk, rows, calls };
}

const ev = (uid, event, host) => normaliseReaderEvent({ uid, event, host });

test("reader event validation: host only, no URL/title can ride along", () => {
  assert.ok(ev("v-abc12345", "open", "novelfull.net"));
  assert.equal(ev("v-abc12345", "open", "www.novelfull.net").host, "novelfull.net");
  assert.equal(ev("v-abc12345", "open", "https://novelfull.net/book/x"), null);
  assert.equal(ev("v-abc12345", "open", "novelfull.net/book/x"), null);
  assert.equal(ev("v-abc12345", "open", "novelfull.net?title=Secret"), null);
  assert.equal(ev("v-abc12345", "read", "novelfull.net"), null);
  assert.equal(ev("", "open", "novelfull.net"), null);
  assert.equal(ev("unknown", "open", "novelfull.net"), null);
  assert.equal(ev("x", "open", "novelfull.net"), null);
  assert.equal(normaliseReaderEvent(null), null);
  // Stored form is a hash, never the raw visitor id.
  const e = ev("v-abc12345", "chapter", "novelfull.net");
  assert.equal(e.visitorHash, hashVisitorId("v-abc12345"));
  assert.match(e.visitorHash, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(e).includes("v-abc12345"));
});

test("reader tracking: unique readers shared across backends, goal maths", async () => {
  const { mk, calls } = mockDb();
  const a = mk(), b = mk(); // Heroku + Northflank, one durable store
  await a.record(ev("v-reader-one", "open", "novelfull.net"));
  await b.record(ev("v-reader-one", "chapter", "novelfull.net"));
  await b.record(ev("v-reader-one", "open", "royalroad.com")); // same reader, 2nd host
  await a.record(ev("v-reader-two", "open", "novelfull.net"));
  await a.record(ev("v-reader-two", "chapter", "novelfull.net"));
  await a.record(ev("v-reader-two", "chapter", "novelfull.net"));

  const s = await mk().summary();
  assert.equal(s.uniqueReaders, 2); // distinct hashes, not rows/events
  assert.equal(s.goal, READER_GOAL_UNIQUE);
  assert.equal(s.remaining, READER_GOAL_UNIQUE - 2);
  assert.equal(s.goalReached, false);
  assert.equal(s.opens, 3);
  assert.equal(s.chapters, 3);
  assert.equal(s.durable, true);
  assert.deepEqual(s.byHost[0], { host: "novelfull.net", uniqueReaders: 2, opens: 2, chapters: 3 });

  // Raw visitor ids never reach the durable store or the URL.
  for (const c of calls) {
    assert.ok(!JSON.stringify(c.body || {}).includes("v-reader"));
    assert.equal(c.headers.Authorization, "Bearer svc-test");
  }
});

test("reader summary: goal reached at 200 unique", () => {
  assert.equal(readerSummary({ uniqueReaders: 199 }).goalReached, false);
  assert.equal(readerSummary({ uniqueReaders: 199 }).remaining, 1);
  assert.equal(readerSummary({ uniqueReaders: 200 }).goalReached, true);
  assert.equal(readerSummary({ uniqueReaders: 250 }).remaining, 0);
});

test("reader tracking: unconfigured/failing store falls back local, never throws", async () => {
  const local = createReaderTrackingStore({ url: "", serviceKey: "" });
  assert.equal(local.configured, false);
  assert.equal(await local.record(ev("v-local-one", "open", "novelfull.net")), false);
  await local.record(ev("v-local-one", "chapter", "novelfull.net"));
  await local.record(ev("v-local-two", "open", "royalroad.com"));
  const s = await local.summary();
  assert.equal(s.uniqueReaders, 2);
  assert.equal(s.opens, 2);
  assert.equal(s.chapters, 1);
  assert.equal(s.durable, false);

  const down = createReaderTrackingStore({
    url: "https://example.supabase.co", serviceKey: "s", summaryCacheMs: 0,
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.equal(await down.record(ev("v-down-one", "open", "novelfull.net")), false);
  const ds = await down.summary(); // local fallback still counted it
  assert.equal(ds.uniqueReaders, 1);
  assert.equal(ds.durable, false);

  // Junk events are refused without touching any store.
  assert.equal(await local.record(null), false);
  assert.equal(await local.record({ visitorHash: "x", event: "read", host: "a.com" }), false);
});

test("reader tracking: library Read EPUB counts toward same unique goal", async () => {
  const { mk } = mockDb();
  const store = mk();
  // Same person reads live on a source site and via Read EPUB in the
  // library/community cards: one unique reader, two by-host rows.
  await store.record(ev("v-library-one", "open", "novelfull.net"));
  await store.record(ev("v-library-one", "open", "library.linktoepub.com"));
  await store.record(ev("v-library-one", "chapter", "library.linktoepub.com"));
  await store.record(ev("v-library-one", "chapter", "library.linktoepub.com"));
  await store.record(ev("v-library-two", "open", "library.linktoepub.com"));
  const s = await mk().summary();
  assert.equal(s.uniqueReaders, 2);
  assert.equal(s.goal, 200);
  assert.equal(s.remaining, 198);
  assert.equal(s.opens, 3);
  assert.equal(s.chapters, 2);
  assert.deepEqual(
    s.byHost.find((h) => h.host === "library.linktoepub.com"),
    { host: "library.linktoepub.com", uniqueReaders: 2, opens: 2, chapters: 2 },
  );
});
