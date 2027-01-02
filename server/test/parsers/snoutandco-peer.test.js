import test from "node:test";
import assert from "node:assert/strict";
import { mockSite } from "./_harness.js";

// Peer config is read once at import (fetch/http.js), so set it before
// importing the parser — the alicesw.test.js pattern. The peer is a
// mockSite route; no network, no real token.
process.env.PEER_FETCH_URLS = "https://peer.example";
process.env.PEER_FETCH_TOKEN = "test-peer-token";
const { tocSnoutAndCo } = await import("../../src/parsers/snoutandco.js");

const SITE = "https://snoutandco.ca";
const WWW = "https://www.snoutandco.ca";
const PEER = "https://peer.example/api/peer/fetch";
const index = { chapters: [{ filename: "001.txt", title: "Arrival" }, { filename: "002.txt", title: "Second" }] };
const boom = () => new Response("boom", { status: 502 });

test("snoutandco: peer backend rescues the TOC when both host spellings fail", async (t) => {
  const requests = mockSite(t, {
    [`${WWW}/demo/chapters.json`]: boom,
    [`${SITE}/demo/chapters.json`]: boom,
    [PEER]: ({ body }) => {
      // The peer is asked for the original address, once.
      assert.equal(JSON.parse(body).url, `${WWW}/demo/chapters.json`);
      return { html: JSON.stringify(index) };
    },
  });
  const out = await tocSnoutAndCo(`${WWW}/directory.html?folder=demo`);
  assert.deepEqual(out.map((c) => c.title), ["Arrival", "Second"]);
  assert.equal(requests.filter((r) => r.url === PEER).length, 1);
});

test("snoutandco: a peer that answers nothing keeps the honest HTTP 404", async (t) => {
  mockSite(t, {
    // No chapters.json routes: both spellings 404, the peer 502s.
    [PEER]: boom,
  });
  await assert.rejects(
    tocSnoutAndCo(`${SITE}/directory.html?folder=gone`),
    (e) => /HTTP 404/.test(e.message) && e.status === 404
  );
});
