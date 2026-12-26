import test from "node:test";
import assert from "node:assert/strict";
import { tocLnmtl } from "../../src/parsers/lnmtl.js";
import { mockSite } from "./_harness.js";

const SITE = "https://lnmtl.com";
const list = (volume, page) => `${SITE}/chapter?volumeId=${volume}&page=${page}`;

test("lnmtl: walks every page of every volume, on the address without www", async (t) => {
  const requests = mockSite(t, {
    [`${SITE}/novel/demo`]: `<a href="/novel/other">Other</a><script>lnmtl.volumes = [{"id":7,"number":1},{"id":9,"number":2}];</script>`,
    [list(7, 1)]: { last_page: 2, data: [{ slug: "demo-1", title: "One" }, { title: "No address" }] },
    [list(7, 2)]: { last_page: 2, data: [{ slug: "demo-2", title: "Two" }] },
    [list(9, 1)]: { last_page: 1, data: [{ slug: "demo-2", title: "Two again" }, { slug: "demo-3" }] },
  });
  assert.deepEqual(await tocLnmtl("https://www.lnmtl.com/novel/demo"), [
    { url: `${SITE}/chapter/demo-1`, title: "One" },
    { url: `${SITE}/chapter/demo-2`, title: "Two" },
    { url: `${SITE}/chapter/demo-3`, title: "demo-3" },
  ]);
  assert.ok(requests.every((r) => r.url.startsWith(SITE)));
});

test("lnmtl: a later page that never loads is an error, not a shorter book", async (t) => {
  mockSite(t, {
    [`${SITE}/novel/demo`]: `<script>lnmtl.volumes = [{"id":7,"number":1}];</script>`,
    [list(7, 1)]: { last_page: 2, data: [{ slug: "demo-1", title: "One" }] },
  });
  await assert.rejects(tocLnmtl(`${SITE}/novel/demo`), /Incomplete chapter list/);
});

test("lnmtl: a first volume that never loads is an error, not a book without it", async (t) => {
  mockSite(t, {
    [`${SITE}/novel/demo`]: `<script>lnmtl.volumes = [{"id":7,"number":1},{"id":9,"number":2}];</script>`,
    [list(9, 1)]: { last_page: 1, data: [{ slug: "demo-51", title: "Fifty-one" }] },
  });
  await assert.rejects(tocLnmtl(`${SITE}/novel/demo`), /Incomplete chapter list/);
});
