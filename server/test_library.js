import { test } from "node:test";
import assert from "node:assert/strict";
import { chapterMarker, libraryEpubPath } from "./src/library.js";

test("chapter count rides in the library filename as -ch<N> marker", () => {
  assert.equal(chapterMarker(3282), "-ch3282");
  assert.equal(chapterMarker(95.9), "-ch95");
  assert.equal(chapterMarker(0), "");
  assert.equal(chapterMarker(undefined), "");
  assert.equal(chapterMarker("junk"), "");
  const { path } = libraryEpubPath("Shadow Slave.epub", 3282);
  assert.match(path, /^books\/\d{4}-\d{2}-\d{2}\/Shadow-Slave-ch3282-[a-z0-9]{6}\.epub$/);
  const old = libraryEpubPath("Shadow Slave.epub");
  assert.match(old.path, /^books\/\d{4}-\d{2}-\d{2}\/Shadow-Slave-[a-z0-9]{6}\.epub$/);
});
