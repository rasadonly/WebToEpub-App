// The combined catalogue search: every site is reported, slow and broken sites
// cannot hold up the rest, and repeated searches reuse answers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchAll, searchSite } from "./src/search/all.js";
import { cachedCatalogue, wordMatcher } from "./src/search/_shared.js";
import { createAttemptLimit } from "./src/attemptLimit.js";
import { searchNoBadNovel } from "./src/search/nobadnovel.js";
import { findBooks, readBookList, searchBookList } from "./src/search/booklist.js";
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

const LIST = readBookList({
  "one.example.com": [["The Iron Lantern", "/category/iron-lantern/", 40], ["Heart of the Iron Lantern Keeper", "/p/keeper.html"], ["RIL", "/category/reborn-in-the-lantern/", 12]],
  "www.two.example.com": [["鐵燈籠傳", "https://old.example.com/t/9"], ["Đèn Lồng Sắt", "/den-long-sat"]],
});
const titles = (query, limit = 30) => findBooks(LIST, query, limit).map((b) => b.title);

test("saved book lists: the exact title comes first, then the ones that contain it", () => {
  assert.deepEqual(titles("the iron lantern"), ["The Iron Lantern", "Heart of the Iron Lantern Keeper"]);
  assert.deepEqual(titles("the iron lantern", 1), ["The Iron Lantern"]);
  assert.deepEqual(findBooks(LIST, "iron lantern", 1)[0], { title: "The Iron Lantern", url: "https://one.example.com/category/iron-lantern/", chapters: 40, site: "one.example.com", author: "", language: "", source: "" });
});

test("saved book lists: the address counts, other scripts and accents work, parts of words do not", () => {
  assert.deepEqual(titles("reborn lantern"), ["RIL"]);
  assert.deepEqual(titles("燈籠"), ["鐵燈籠傳"]);
  assert.equal(findBooks(LIST, "燈籠", 1)[0].url, "https://old.example.com/t/9");
  assert.deepEqual(titles("den long sat"), ["Đèn Lồng Sắt"]);
  assert.deepEqual(titles("eart"), []);
  assert.deepEqual(titles("the of"), ["Heart of the Iron Lantern Keeper"]);
  assert.deepEqual(titles("  "), []);
});

test("the saved list itself is complete enough to search", async () => {
  const { sites } = JSON.parse(readFileSync(new URL("./src/search/bookList.json", import.meta.url), "utf8"));
  const books = Object.values(sites).flat();
  assert.ok(Object.keys(sites).length >= 140 && books.length >= 2000, `${Object.keys(sites).length} sites, ${books.length} books`);
  assert.ok(books.every(([title, path]) => title.trim() && /^(?:\/|https?:\/\/)/.test(path)));
  const [site, [[title]]] = Object.entries(sites)[0];
  assert.ok((await searchBookList(title)).some((b) => b.title === title && b.site === site.replace(/^www\./, "")));
});

import { fictionLiveSearchResults } from "./src/search/fictionlive.js";
import { bakaTsukiSearchResults } from "./src/search/bakatsuki.js";

test("fictionlive search maps suggest stories to story home URLs", () => {
  const data = { stories: [
    { _id: "abc123", t: "Some Invented Tale (Quest)", u: [{ n: "inventedauthor" }] },
    { _id: "abc123", t: "Duplicate", u: [] },
    { _id: "", t: "No id" },
  ] };
  assert.deepEqual(fictionLiveSearchResults(data), [
    { title: "Some Invented Tale (Quest)", url: "https://fiction.live/stories/Some-Invented-Tale-Quest/abc123/home", chapters: 0, author: "inventedauthor", language: "", source: "" },
  ]);
  assert.deepEqual(fictionLiveSearchResults({ stories: [] }), []);
});

test("bakatsuki search keeps series pages, drops chapter subpages", () => {
  const data = { query: { search: [
    { title: "Invented Series" },
    { title: "Invented Series:Volume1_Chapter1" },
    { title: "Invented Series:Volume 01" },
    { title: "Re:Invented - English" },
    { title: "Hack RE:1000" },
  ] } };
  assert.deepEqual(bakaTsukiSearchResults(data).map((r) => r.title), ["Invented Series", "Re:Invented - English"]);
  assert.equal(bakaTsukiSearchResults(data)[0].url, "https://www.baka-tsuki.org/project/index.php?title=Invented_Series");
  assert.deepEqual(bakaTsukiSearchResults({ query: { search: [] } }), []);
});

import { searchGluttonyfiction } from "./src/search/gluttonyfiction.js";
test("eFiction POST search parses viewstory links from response body", async (t) => {
  const html = `<a href="viewstory.php?sid=12">Christmas Magic</a><a href="viewstory.php?sid=12">dup</a>`;
  mockSite(t, { "https://gluttonyfiction.com/search.php?action=advanced": html });
  const r = await searchGluttonyfiction("Christmas Magic");
  assert.equal(r.length, 1);
  assert.equal(r[0].title, "Christmas Magic");
  assert.match(r[0].url, /sid=12/);
});
