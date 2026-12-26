import test from "node:test";
import assert from "node:assert/strict";
import { tocWordPressList } from "../../src/parsers/wordpresslist.js";
import { mockSite } from "./_harness.js";

const SITE = "https://group.example";

test("wordpresslist: without the WordPress API, reads the chapter links in the post", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<a href="/chapter-99/">Sidebar chapter</a><div class="entry-content"><a href="/demo-chapter-1/">One</a>
      <a href="/demo-2/">Episode 2</a><a href="/donate/">Support us</a><a href="#top">Chapter top</a></div>`,
  });
  assert.deepEqual(await tocWordPressList(`${SITE}/demo/`), [
    { url: `${SITE}/demo-chapter-1/`, title: "One" },
    { url: `${SITE}/demo-2/`, title: "Episode 2" },
  ]);
});
