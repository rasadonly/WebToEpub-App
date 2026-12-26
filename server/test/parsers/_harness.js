// Offline harness for the site parser tests. mockSite() replaces fetch and DNS
// for one test, so the real parser and fetch code runs without the network.
import dns from "node:dns/promises";

// Public proxies are unwrapped: a route answers however the parser reached it.
function targetOf(url) {
  const inner = url.match(/^https:\/\/(?:epub-cors-proxy|loveable-proxy|api\.codetabs|corsproxy|api\.cors|api\.allorigins)[^?]*\?(?:url|quest)=(.+)$/);
  const target = new URL(inner ? decodeURIComponent(inner[1]) : url);
  target.hash = ""; // never sent to a server
  return target.href;
}

function toResponse(reply) {
  if (reply instanceof Response) return reply;
  return typeof reply === "string"
    ? new Response(reply, { headers: { "content-type": "text/html; charset=utf-8" } })
    : Response.json(reply);
}

/**
 * routes: { "https://site/page": reply }, where reply is an HTML string, an
 * object (sent as JSON), a Response, or a function of { url, method, headers,
 * body } returning one of those. Anything else gets a 404.
 * Returns the list of requests made, as { url, method, headers, body }.
 */
export function mockSite(t, routes) {
  const table = new Map(Object.entries(routes).map(([url, reply]) => [new URL(url).href, reply]));
  const requests = [];
  // A test may set up a second site: undo the first, or its mocks would stack.
  for (const fn of [dns.lookup, globalThis.fetch, globalThis.setTimeout]) fn.mock?.restore();
  t.mock.method(dns, "lookup", async () => [{ address: "93.184.215.14", family: 4 }]);
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const url = targetOf(String(input?.url || input));
    if (url.startsWith("http://127.0.0.1")) throw new TypeError("fetch failed"); // stealth helper is off
    const request = { url, method: (init.method || "GET").toUpperCase(), headers: new Headers(init.headers), body: init.body };
    requests.push(request);
    const reply = table.get(url);
    if (reply === undefined) return new Response("not found", { status: 404 });
    if (reply instanceof Response) return reply.clone();
    return toResponse(typeof reply === "function" ? await reply(request) : reply);
  });
  // Pacing and retry waits run 50x faster.
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms = 0, ...args) => realSetTimeout(fn, ms / 50, ...args));
  return requests;
}

/** Invented paragraphs, long enough to pass every "is this a chapter" check. */
export function prose(word, count = 12) {
  return Array.from({ length: count }, (_, i) => `<p>${word} line ${i + 1} is an invented sentence used only for testing.</p>`).join("\n");
}

/** Visible text of an HTML string. */
export const textOf = (html) => String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
