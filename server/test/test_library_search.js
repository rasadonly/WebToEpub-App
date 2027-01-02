import assert from "node:assert/strict";
import test from "node:test";
import { searchLibraryMatches } from "../src/libraryIndex.js";

// Mirrors titleFromLibraryPath's shape without importing the fetcher.
const titleFromPath = (p) => p.split("/").pop()
  .replace(/\.epub(\.txt)?$/i, "")
  .replace(/(-ch\d+)?-[a-z0-9]{6}$/i, "")
  .replace(/[_-]+/g, " ")
  .trim();

const files = [
  ["books/2026-08-08/shadow_slave-j85f92.epub", 305_533],
  ["books/2026-08-09/shadow_slave-e1hfg9.epub", 12_203_187],
  ["books/2026-10-12/shadow-slave-asura-scans-aaaaaa.epub", 14_000_000],
  ["books/2026-12-18/the_charm_of_soul_pets-9o1anm.epub", 8_884_528],
  ["books/2026-12-18/tiny_shadow_slave-bbbbbb.epub", 5_596],
  ["books/2026-12-18/unrelated_book-cccccc.epub", 9_000_000],
];

test("exact title returns biggest copy first, deduped per title", () => {
  const hits = searchLibraryMatches(files, "shadow slave", titleFromPath);
  assert.equal(hits[0].title, "Shadow Slave");
  assert.equal(hits[0].size, 12_203_187);
  assert.equal(hits.filter((h) => h.title === "Shadow Slave").length, 1);
  assert.ok(hits.some((h) => h.title.includes("Asura")));
  assert.ok(!hits.some((h) => h.path.includes("tiny")));
});

test("full title and nonsense queries", () => {
  assert.equal(searchLibraryMatches(files, "The Charm Of Soul Pets", titleFromPath)[0].size, 8_884_528);
  assert.deepEqual(searchLibraryMatches(files, "zzzzqqqqxxyy", titleFromPath), []);
  assert.deepEqual(searchLibraryMatches(files, "ab", titleFromPath), []);
});
