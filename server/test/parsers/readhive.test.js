import test from "node:test";
import assert from "node:assert/strict";
import { readhiveChapters } from "../../src/parsers/readhive.js";

test("readhive: TOC reverses newest-first rows, clean titles without age", () => {
  const html = `<html><body><main>
    <div x-show="tab === 'about'"><a href="https://readhive.org/series/125300/99">About link</a></div>
    <div x-show="tab === 'releases'">
      <a href="#releases">Releases | 3</a>
      <a href="https://readhive.org/series/125300/1.1"><span class="ml-1">Chapter 1.1</span><span>1 year ago</span></a>
      <a href="https://readhive.org/series/125300/0"><span class="ml-1">Chapter 0</span><span>1 year ago</span></a>
      <a href="https://readhive.org/series/125300/1.1"><span class="ml-1">Chapter 1.1</span><span>1 year ago</span></a>
    </div>
  </main></body></html>`;
  assert.deepEqual(readhiveChapters(html, "https://readhive.org/series/125300/#releases"), [
    { url: "https://readhive.org/series/125300/0", title: "Chapter 0" },
    { url: "https://readhive.org/series/125300/1.1", title: "Chapter 1.1" },
  ]);
});
