import test from "node:test";
import assert from "node:assert/strict";
import { bodyKonkon, tocKonkon } from "../../src/parsers/konkon.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://konkon.ink";
const API = "https://api-k.konkon.ink/api/public";

test("konkon: joins the API pages and sorts chapters inside each volume", async (t) => {
  mockSite(t, {
    [`${API}/novels/demo`]: { data: { chapters_pagination: { last_page: 2 }, volumes: [
      { chapters: [{ id: 12, slug: "b", title: "Bridge", sort_order: 2 }, { id: 11, slug: "a", title: "Arrival", sort_order: 1 }] },
    ] } },
    [`${API}/novels/demo?page=2`]: { data: { volumes: [{ chapters: [{ id: 12, slug: "b", title: "Bridge", sort_order: 2 }, { id: 13, slug: "c", order: 3 }] }] } },
  });
  assert.deepEqual(await tocKonkon(`${SITE}/read/demo`), [
    { url: `${SITE}/read/chapter/11/a`, title: "Arrival" },
    { url: `${SITE}/read/chapter/12/b`, title: "Bridge" },
    { url: `${SITE}/read/chapter/13/c`, title: "Chapter 3" },
  ]);
  assert.deepEqual(await tocKonkon(`${SITE}/about`), []);
});

test("konkon: returns the chapter text, and says when a chapter is locked", async (t) => {
  mockSite(t, {
    [`${API}/chapters/11`]: { data: { title: "Arrival", content: "<p>Open story</p>" } },
    [`${API}/chapters/12`]: { data: { title: "Bridge", price: 5 } },
  });
  assert.equal(await bodyKonkon(`${SITE}/read/chapter/11/a`), "<p>Open story</p>");
  await assert.rejects(bodyKonkon(`${SITE}/read/chapter/12/b`), /locked/);
});

test("konkon: a page without a chapter number is read from its article", async (t) => {
  mockSite(t, { [`${SITE}/notes/demo`]: `<nav>Site menu</nav><article>${prose("Note")}</article>` });
  const text = textOf(await bodyKonkon(`${SITE}/notes/demo`));
  assert.match(text, /^Note line 1 .*Note line 12 /);
  assert.doesNotMatch(text, /Site menu/);
});
