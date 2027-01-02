// Persistent, shared Firecrawl credit counter (2 Jan 2027).
//
// Why: the monthly cap counter used to live only in a JSON file under
// JOB_STATE_DIR, so every restart/deploy wiped it and Heroku +
// Northflank each counted (and spent) against their own copy of the
// cap. This store keeps one row per month in Supabase
// (firecrawl_credit_counter, see
// supabase/migrations/20270102130000_firecrawl_credit_counter.sql) and
// increments it atomically through the firecrawl_charge RPC, so the
// cap is global across backends and survives restarts.
//
// Same pattern as royalRoadCookieStore.js: minimal PostgREST client,
// no new dependency, service-role key from server env only
// (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY), fetchImpl injectable
// for tests. Unlike the cookie store, every method here is
// best-effort and NEVER throws: accounting must not break fetching.
// Unconfigured (env missing) or any failure returns null and the
// caller falls back to the local file counter, i.e. today's
// behaviour. No secrets are logged; the counter holds only a month,
// a credit total, and per-host credit totals.

export function createFirecrawlCapStore({
  url = process.env.SUPABASE_URL || "",
  serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  fetchImpl = fetch,
} = {}) {
  const base = String(url || "").replace(/\/$/, "");
  const configured = !!(base && serviceKey);
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
  async function req(path, init = {}) {
    const res = await fetchImpl(`${base}/rest/v1/${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers || {}) },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`firecrawl cap store HTTP ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  return {
    configured,
    // Current month's shared total, or null when unconfigured, no row
    // yet, or the read fails. byHost is the DB's per-host credit map
    // ({ host: { credits } }); fetch/chapter counts stay local-only.
    async load(month) {
      if (!configured || !/^\d{4}-\d{2}$/.test(String(month || ""))) return null;
      try {
        const rows = await req(
          `firecrawl_credit_counter?month=eq.${encodeURIComponent(month)}&select=month,credits,by_host,updated_at`
        );
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row || !Number.isFinite(Number(row.credits))) return null;
        return {
          month: String(row.month || month),
          credits: Number(row.credits),
          byHost: row.by_host && typeof row.by_host === "object" ? row.by_host : {},
        };
      } catch {
        return null; // best effort: local file counter still applies
      }
    },
    // Atomically add `credits` for `host` to the month row and return
    // the new shared total, or null when unconfigured / invalid /
    // failed. The RPC (not a read-modify-write here) is what makes
    // concurrent Heroku + Northflank charges safe.
    async charge(month, credits, host) {
      const n = Math.round(Number(credits));
      if (!configured || !/^\d{4}-\d{2}$/.test(String(month || "")) || !Number.isFinite(n) || n <= 0) return null;
      try {
        const out = await req("rpc/firecrawl_charge", {
          method: "POST",
          body: JSON.stringify({
            p_month: String(month),
            p_credits: n,
            p_host: String(host || "unknown").toLowerCase().replace(/^www\./, "") || "unknown",
          }),
        });
        // PostgREST returns a scalar function result as a bare JSON
        // number; tolerate the row-wrapped shape too.
        const total = Array.isArray(out) ? Number(out[0]?.firecrawl_charge) : Number(out);
        return Number.isFinite(total) ? total : null;
      } catch {
        return null; // best effort: caller keeps its local total
      }
    },
  };
}
