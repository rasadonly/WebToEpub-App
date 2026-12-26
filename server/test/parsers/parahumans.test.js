import test from "node:test";
import assert from "node:assert/strict";
import { tocParahumans } from "../../src/parsers/parahumans.js";
import { mockSite } from "./_harness.js";

const SITE = "https://parahumans.wordpress.com";

test("parahumans: collects both chapter address styles in page order", async (t) => {
  mockSite(t, {
    [`${SITE}/table-of-contents/`]: `<a href="/2010/01/01/sidebar-post/">Sidebar</a><div class="entry-content">
      <a href="/category/stories-arcs-1-10/arc-1/1-01/">1.1</a><a href="${SITE}/2012/06/30/demo-12-2/">12.2</a>
      <a href="${SITE}/2012/06/30/demo-12-2/">12.2 again</a><a href="${SITE}/2012/07/03/demo-12-3/"></a>
      <a href="${SITE}/about/">About</a><a href="https://example.com/2012/06/30/x/">Elsewhere</a></div>`,
  });
  assert.deepEqual(await tocParahumans(`${SITE}/table-of-contents/`), [
    { url: `${SITE}/category/stories-arcs-1-10/arc-1/1-01/`, title: "1.1" },
    { url: `${SITE}/2012/06/30/demo-12-2/`, title: "12.2" },
    { url: `${SITE}/2012/07/03/demo-12-3/`, title: "demo-12-3" },
  ]);
});
