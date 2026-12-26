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

test("wordpresslist: reads every post of the book's own category from the WordPress API", async (t) => {
  const api = `${SITE}/wp-json/wp/v2`;
  const posts = (page) => `${api}/posts?categories=8&per_page=100&orderby=date&order=asc&page=${page}`;
  const post = (n) => ({ link: `${SITE}/p${n}/`, slug: `p${n}`, title: { rendered: `Lin&#8217;s day ${n}` } });
  const routes = {
    [`${SITE}/category/demo/`]: "<p>Category page</p>",
    [`${api}/categories?slug=demo`]: [{ id: 8, count: 101 }],
    [posts(1)]: Array.from({ length: 100 }, (_, i) => post(i + 1)),
  };
  mockSite(t, { ...routes, [posts(2)]: [post(101)] });
  const expected = Array.from({ length: 101 }, (_, i) => ({ url: `${SITE}/p${i + 1}/`, title: `Lin’s day ${i + 1}` }));
  assert.deepEqual(await tocWordPressList(`${SITE}/category/demo/`), expected);
  t.mock.restoreAll();
  mockSite(t, routes);
  await assert.rejects(tocWordPressList(`${SITE}/category/demo/`), /Incomplete chapter list/);
});
