// The combined catalogue search: every site is reported, slow and broken sites
// cannot hold up the rest, and repeated searches reuse answers.
import test from "node:test";
import assert from "node:assert/strict";
import { searchAll, searchSite } from "./src/search/all.js";
import { cachedCatalogue, wordMatcher } from "./src/search/_shared.js";
import { createAttemptLimit } from "./src/attemptLimit.js";
import { searchNoBadNovel } from "./src/search/nobadnovel.js";
import { mockSite } from "./test/parsers/_harness.js";

let slugs = 0;
const site = (fn) => ({ slug: `demo${++slugs}`, domain: `demo${slugs}.example.com`, fn });
const book = (title) => ({ title, url: `https://demo.example.com/${title}` });
const collect = async (query, options) => {
  const reports = [];
  await searchAll(query, { ...options, onSite: (r) => reports.push(r) });
  return reports;
};

test("every site is reported once, and one failure or delay does not hold up the rest", async () => {
  const sites = [site(async () => [book("a")]), site(async () => { throw new Error("broken"); }), site(() => new Promise(() => {})), site(() => { throw new Error("broken at once"); })];
  const reports = await collect("tale", { sites, timeoutMs: 40 });
  assert.deepEqual(reports.map((r) => [r.done, r.total]), [[1, 4], [2, 4], [3, 4], [4, 4]]);
  const by = Object.fromEntries(reports.map((r) => [r.site, r.error || r.results.length]));
  assert.deepEqual(by, { [sites[0].domain]: 1, [sites[1].domain]: "broken", [sites[2].domain]: "timed out", [sites[3].domain]: "broken at once" });
});

test("a repeated search reuses the answer, a failed one is asked again", async () => {
  let calls = 0;
  const ok = site(async () => { calls++; return [book("a")]; });
  await Promise.all([searchSite(ok, "Iron  Lantern"), searchSite(ok, "iron lantern ")]);
  await searchSite(ok, "iron lantern");
  assert.equal(calls, 1);
  await searchSite(ok, "other");
  assert.equal(calls, 2);
  let tries = 0;
  const flaky = site(async () => { if (++tries === 1) throw new Error("down"); return []; });
  await assert.rejects(searchSite(flaky, "x"), /down/);
  assert.deepEqual(await searchSite(flaky, "x"), []);
});

test("a slow site's answer is kept for the next search", async () => {
  let finish;
  const slow = site(() => new Promise((resolve) => { finish = resolve; }));
  assert.equal((await collect("tale", { sites: [slow], timeoutMs: 20 }))[0].error, "timed out");
  finish([book("late")]);
  assert.equal((await collect("tale", { sites: [slow], timeoutMs: 1000 }))[0].results.length, 1);
});

test("leaving stops the reports and sites that have not started", async () => {
  const left = new AbortController();
  let started = 0;
  const release = [];
  const sites = Array.from({ length: 60 }, () => site(() => { started++; return new Promise((r) => release.push(r)); }));
  const reports = [];
  const running = searchAll("tale", { sites, signal: left.signal, onSite: (r) => reports.push(r) });
  await new Promise((r) => setTimeout(r, 10));
  const begun = started;
  assert.ok(begun > 0 && begun < 60);
  left.abort();
  await running;
  for (const r of release) r([]);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(started, begun);
  assert.equal(reports.length, 0);
});

test("a catalogue with missing pages is not kept", async () => {
  let loads = 0;
  const catalogue = cachedCatalogue(async () => ({ list: [++loads], complete: loads > 1 }));
  assert.deepEqual(await Promise.all([catalogue(), catalogue()]), [[1], [1]]);
  assert.deepEqual(await catalogue(), [2]);
  assert.deepEqual(await catalogue(), [2]);
});

test("words match in any order, without case, accents or punctuation", () => {
  const matches = wordMatcher("lantern, IRON");
  assert.ok(matches("The Iron-Lantern"));
  assert.ok(wordMatcher("dragons path")("Dragon's Path"));
  assert.ok(wordMatcher("cafe")("Café"));
  assert.ok(!matches("Iron Street"));
  assert.ok(!wordMatcher("!!!")("anything"));
});

test("nobadnovel reads its listing once for several searches", async (t) => {
  const page = (...names) => names.map((n) => `<a class="line-clamp-2" href="/series/${n.toLowerCase().replaceAll(" ", "-")}">${n}</a>`).join("");
  const requests = mockSite(t, {
    "https://www.nobadnovel.com/series": page("Iron Lantern", "Quiet Days") + `<a href="/series/page/2">2</a>`,
    "https://www.nobadnovel.com/series/page/2": page("Lantern of Iron"),
  });
  assert.deepEqual((await searchNoBadNovel("lantern iron")).map((b) => b.title), ["Iron Lantern", "Lantern of Iron"]);
  assert.deepEqual((await searchNoBadNovel("quiet")).map((b) => b.url), ["https://www.nobadnovel.com/series/quiet-days"]);
  assert.equal(requests.length, 2);
});

test("too many wrong attempts lock one visitor out for a while", () => {
  let time = 0;
  const limit = createAttemptLimit(3, 1000, () => time);
  for (let i = 0; i < 3; i++) { assert.equal(limit.blocked("a"), false); limit.fail("a"); }
  assert.equal(limit.blocked("a"), true);
  assert.equal(limit.blocked("b"), false);
  time = 1001;
  assert.equal(limit.blocked("a"), false);
  limit.fail("a"); limit.fail("a"); limit.clear("a"); limit.fail("a");
  assert.equal(limit.blocked("a"), false);
});
