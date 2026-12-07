// Regenerates the static site list in public/sites.html from the live
// /api/sites endpoint (239 domains as of Dec 2026). Each entry links to its
// per-site converter page when one exists under public/convert/<domain>/,
// otherwise to /convert?site=<domain>.
// Run manually after sites are added/removed (NOT part of the Pages build,
// so a backend outage can never block a deploy):
//   node scripts/generate-sites-list.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const API = "https://link-to-epub-37130-dfa858b712fc.herokuapp.com/api/sites";

const res = await fetch(API, { signal: AbortSignal.timeout(30_000) });
if (!res.ok) throw new Error(`/api/sites failed: ${res.status}`);
const { count, domains } = await res.json();
if (!Array.isArray(domains) || domains.length !== count) {
  throw new Error(`unexpected /api/sites shape: count=${count}, domains=${domains?.length}`);
}
const sorted = [...domains].sort((a, b) => a.localeCompare(b));
const items = sorted
  .map((d) => {
    const href = existsSync(join(ROOT, "public", "convert", d, "index.html"))
      ? `/convert/${d}/`
      : `/convert?site=${encodeURIComponent(d)}`;
    return `      <li><a href="${href}">${d}</a></li>`;
  })
  .join("\n");

const p = join(ROOT, "public", "sites.html");
const html = readFileSync(p, "utf-8");
const start = "<!-- SITES-LIST-START -->";
const end = "<!-- SITES-LIST-END -->";
const i = html.indexOf(start);
const j = html.indexOf(end);
if (i < 0 || j < 0 || j < i) throw new Error("sites.html list markers not found");
const next = html.slice(0, i + start.length) + "\n    <ul class=\"site-list\">\n" + items + "\n    </ul>\n    " + html.slice(j);
writeFileSync(p, next);
console.log(`sites.html: wrote ${sorted.length} sites`);
