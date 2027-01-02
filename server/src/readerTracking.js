// Live-reader tracking (2 Jan 2027).
//
// Goal (user's word): count unique live readers; at 200 unique readers
// he will consider adding ads to the reader. Privacy by design: the
// browser sends its existing random visitor id + event kind + source
// HOST only. The server stores a SHA-256 hash of the visitor id —
// never the raw id, never a URL, title, chapter, or any content.
// Rows live in Supabase (reader_visitor_hosts, see
// supabase/migrations/20270102150000_reader_tracking.sql) so the
// unique count is global across Heroku + Northflank and survives
// restarts/deploys. Same minimal PostgREST pattern as
// firecrawlCapStore.js; service-role key from server env only.
//
// Best-effort everywhere: tracking must never break reading. When
// Supabase is unconfigured/unreachable, an in-process fallback keeps
// counting (durable:false in the summary) so local dev and a Supabase
// outage still show numbers instead of errors.
import crypto from "node:crypto";

export const READER_GOAL_UNIQUE = 200;
export const READER_EVENTS = new Set(["open", "chapter"]);

/** Hash a visitor id for storage. Raw ids are never persisted. */
export function hashVisitorId(uid) {
  return crypto.createHash("sha256").update(String(uid || "")).digest("hex");
}

/** Validate/normalise one client event, or null when it is junk.
 *  Accepts only: uid (the random per-browser token), event
 *  open|chapter, host (a bare hostname — paths/URLs are refused so
 *  no book identity can ride along). */
export function normaliseReaderEvent(body) {
  const uid = String(body?.uid || "").trim();
  const event = String(body?.event || "").trim().toLowerCase();
  const host = String(body?.host || "").trim().toLowerCase().replace(/^www\./, "");
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(uid) || uid === "unknown") return null;
  if (!READER_EVENTS.has(event)) return null;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) || host.length > 253) return null;
  return { visitorHash: hashVisitorId(uid), event, host };
}

/** Shape every summary the same way, wherever the numbers came from. */
export function readerSummary({ uniqueReaders = 0, opens = 0, chapters = 0, byHost = [], durable = false } = {}) {
  const unique = Math.max(0, Math.round(Number(uniqueReaders) || 0));
  return {
    uniqueReaders: unique,
    goal: READER_GOAL_UNIQUE,
    remaining: Math.max(0, READER_GOAL_UNIQUE - unique),
    goalReached: unique >= READER_GOAL_UNIQUE,
    opens: Math.max(0, Math.round(Number(opens) || 0)),
    chapters: Math.max(0, Math.round(Number(chapters) || 0)),
    byHost: Array.isArray(byHost) ? byHost.slice(0, 20) : [],
    durable: !!durable,
  };
}

export function createReaderTrackingStore({
  url = process.env.SUPABASE_URL || "",
  serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  fetchImpl = fetch,
  summaryCacheMs = 30_000,
} = {}) {
  const base = String(url || "").replace(/\/$/, "");
  const configured = !!(base && serviceKey);
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
  // In-process fallback (also the local-dev store): hash -> host ->
  // { opens, chapters }. Hashes only, same as the durable rows.
  const local = new Map();
  let cachedSummary = null;
  let cachedAt = 0;

  async function rpc(name, payload) {
    const res = await fetchImpl(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`reader tracking HTTP ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  function recordLocal({ visitorHash, event, host }) {
    let hosts = local.get(visitorHash);
    if (!hosts) local.set(visitorHash, (hosts = new Map()));
    const row = hosts.get(host) || { opens: 0, chapters: 0 };
    if (event === "open") row.opens += 1; else row.chapters += 1;
    hosts.set(host, row);
  }

  function localSummary() {
    let opens = 0, chapters = 0;
    const perHost = new Map();
    for (const hosts of local.values()) {
      for (const [host, row] of hosts) {
        opens += row.opens; chapters += row.chapters;
        const h = perHost.get(host) || { host, uniqueReaders: 0, opens: 0, chapters: 0 };
        h.uniqueReaders += 1; h.opens += row.opens; h.chapters += row.chapters;
        perHost.set(host, h);
      }
    }
    return readerSummary({
      uniqueReaders: local.size, opens, chapters, durable: false,
      byHost: [...perHost.values()].sort((a, b) => b.uniqueReaders - a.uniqueReaders || b.chapters - a.chapters),
    });
  }

  return {
    configured,
    /** Record one validated event. Never throws. Returns true when
     *  the durable store took it, false for the local fallback. */
    async record(event) {
      if (!event?.visitorHash || !READER_EVENTS.has(event.event) || !event.host) return false;
      cachedSummary = null; // next summary re-reads
      if (configured) {
        try {
          await rpc("record_reader_event", {
            p_visitor_hash: event.visitorHash,
            p_event: event.event,
            p_host: event.host,
          });
          return true;
        } catch { /* fall through to local counting */ }
      }
      recordLocal(event);
      return false;
    },
    /** Unique readers vs the 200 goal + opens/chapters + top hosts.
     *  Cached briefly: the Admin Panel polls the job list, and this
     *  aggregate does not need to run on every poll. Never throws. */
    async summary() {
      if (configured && cachedSummary && Date.now() - cachedAt < summaryCacheMs) return cachedSummary;
      if (configured) {
        try {
          const out = await rpc("reader_tracking_summary", {});
          const row = Array.isArray(out) ? out[0] : out;
          if (row && typeof row === "object") {
            cachedSummary = readerSummary({
              uniqueReaders: row.unique_readers,
              opens: row.opens,
              chapters: row.chapters,
              byHost: Array.isArray(row.by_host) ? row.by_host.map((h) => ({
                host: String(h.host || ""),
                uniqueReaders: Number(h.unique_readers) || 0,
                opens: Number(h.opens) || 0,
                chapters: Number(h.chapters) || 0,
              })) : [],
              durable: true,
            });
            cachedAt = Date.now();
            return cachedSummary;
          }
        } catch { /* local fallback below */ }
      }
      return localSummary();
    },
  };
}
