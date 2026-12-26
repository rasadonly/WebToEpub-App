import test from "node:test";
import assert from "node:assert/strict";
import { guardedFetch, isPrivateHost, publicUrlErrorAsync } from "./src/fetch/guard.js";
import { httpGet } from "./src/fetch/http.js";

const publicLookup = async () => [{ address: "93.184.215.14", family: 4 }];
const redirect = (status, location) => new Response(null, { status, headers: { location } });

test("internal addresses are recognised in every notation", () => {
  for (const host of [
    "localhost", "api.localhost", "db.internal", "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "[::1]", "[::]", "[fd00::1]", "[fe80::1]",
    new URL("http://[::ffff:127.0.0.1]/").hostname, new URL("http://[::ffff:169.254.169.254]/").hostname,
    new URL("http://2130706433/").hostname,
  ]) assert.equal(isPrivateHost(host), true, host);
  for (const host of ["example.com", "8.8.8.8", "172.32.0.1", "[2606:4700::1111]", "fcbarcelona.com"]) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test("a public name that resolves to an internal address is refused", async () => {
  assert.equal(await publicUrlErrorAsync("http://rebind.test/", async () => [{ address: "10.0.0.5" }]), "that address is not allowed");
  assert.equal(await publicUrlErrorAsync("http://ok.test/", publicLookup), null);
  assert.equal(await publicUrlErrorAsync("file:///etc/passwd"), "only http(s) URLs are supported");
});

test("a redirect to an internal address is never requested", async () => {
  const requested = [];
  const fetchImpl = async (url) => { requested.push(url); return redirect(302, "http://169.254.169.254/latest/"); };
  await assert.rejects(
    guardedFetch("http://a.test/", {}, { fetchImpl, lookup: publicLookup }),
    (e) => e.addressNotAllowed === true,
  );
  assert.deepEqual(requested, ["http://a.test/"]);
});

test("redirects keep same-site cookies, drop them cross-site, and turn POST into GET", async () => {
  const seen = [];
  const replies = [redirect(302, "/next"), redirect(307, "http://other.test/end"), new Response("done")];
  const fetchImpl = async (url, init) => {
    seen.push({ url, method: init.method, body: init.body, cookie: init.headers.get("cookie"), type: init.headers.get("content-type") });
    return replies.shift();
  };
  const response = await guardedFetch(
    "http://site.test/form",
    { method: "POST", body: "q=1", headers: { Cookie: "s=1", "Content-Type": "text/plain" } },
    { fetchImpl, lookup: publicLookup },
  );
  assert.equal(await response.text(), "done");
  assert.deepEqual(seen, [
    { url: "http://site.test/form", method: "POST", body: "q=1", cookie: "s=1", type: "text/plain" },
    { url: "http://site.test/next", method: "GET", body: undefined, cookie: "s=1", type: null },
    { url: "http://other.test/end", method: "GET", body: undefined, cookie: null, type: null },
  ]);
});

test("a redirect loop ends with an error", async () => {
  const fetchImpl = async () => redirect(302, "http://loop.test/");
  await assert.rejects(guardedFetch("http://loop.test/", {}, { fetchImpl, lookup: publicLookup }), /too many redirects/);
});

test("the shared page fetcher refuses internal addresses before trying any route", async () => {
  await assert.rejects(httpGet("http://127.0.0.1:1/"), (e) => e.addressNotAllowed === true);
});
