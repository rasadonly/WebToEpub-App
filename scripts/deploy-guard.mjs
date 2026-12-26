#!/usr/bin/env node
// Deploy guard (2026-12-26, Knight incident): refuse to deploy while
// conversion jobs are running or queued on the primary backend.
// A deploy restarts the dyno; even with durable checkpoints a running
// job loses its chapter spool and must re-download, and before the
// checkpoint fix a near-finished job (Knight, 901/1027) was lost
// outright. Rule: deploy only at zero running+queued jobs, or with
// the user's explicit override (--force-override, named as such so
// it is never typed by habit).
//
// Usage:
//   node scripts/deploy-guard.mjs [--url <backend>] [--force-override]
// Exit 0 = safe to deploy, 1 = jobs active / backend unreachable.
const args = process.argv.slice(2);
const force = args.includes("--force-override");
const urlIdx = args.indexOf("--url");
const base = (urlIdx >= 0 ? args[urlIdx + 1] : process.env.BACKEND_URL || "https://link-to-epub-37130-dfa858b712fc.herokuapp.com").replace(/\/$/, "");

let health;
try {
  const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  health = await res.json();
} catch (e) {
  console.error(`deploy-guard: cannot reach ${base}/health (${e.message}) — refusing to deploy blind.`);
  process.exit(1);
}

const running = Number(health.runningJobs || 0);
const queued = Number(health.queuedJobs || 0);
console.log(`deploy-guard: ${base} running=${running} queued=${queued} totalJobs=${health.jobs ?? "?"}`);

if (running + queued > 0) {
  if (force) {
    console.warn("deploy-guard: OVERRIDE — deploying with active jobs at explicit user instruction. Jobs will checkpoint and resume, but chapter spools re-download.");
    process.exit(0);
  }
  console.error("deploy-guard: BLOCKED — jobs are running/queued. Wait for zero, or get the user's explicit override and re-run with --force-override.");
  process.exit(1);
}
console.log("deploy-guard: OK — zero running/queued jobs, safe to deploy.");
