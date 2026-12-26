// SSRF guard: URLs that come from users (or from pages users point us at) must
// be http(s) to public hosts, on the first request and on every redirect hop.
// The address is checked before the request, so a name that re-resolves to a
// private address between check and connect (DNS rebinding) is not covered.
import dns from "node:dns/promises";
import net from "node:net";

const NOT_ALLOWED = "that address is not allowed";
const DNS_TTL_MS = 10 * 60 * 1000;
const MAX_REDIRECTS = 20; // same limit as fetch's own redirect: "follow"

// BlockList also matches IPv4-mapped IPv6 (::ffff:7f00:1) against v4 ranges.
const privateRanges = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) privateRanges.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
]) privateRanges.addSubnet(address, prefix, "ipv6");

export function isPrivateHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "localhost" || /\.(localhost|local|internal)$/.test(h)) return true;
  const family = net.isIP(h);
  return family ? privateRanges.check(h, family === 6 ? "ipv6" : "ipv4") : false;
}

function publicUrlError(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { return "invalid URL"; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "only http(s) URLs are supported";
  return isPrivateHost(u.hostname) ? NOT_ALLOWED : null;
}

const dnsCache = new Map(); // host -> { err, at }

/** Why a URL may not be fetched, or null. Lookup failures do not block: the
 *  fetch itself then fails honestly. */
export async function publicUrlErrorAsync(url, lookup = dns.lookup) {
  const literal = publicUrlError(url);
  if (literal) return literal;
  const host = new URL(String(url)).hostname.toLowerCase();
  if (net.isIP(host.replace(/^\[|\]$/g, ""))) return null;
  const hit = dnsCache.get(host);
  if (hit && Date.now() - hit.at < DNS_TTL_MS) return hit.err;
  let err = null;
  try {
    const records = await lookup(host, { all: true });
    if (records.some((r) => isPrivateHost(r.address))) err = NOT_ALLOWED;
  } catch { return null; }
  if (dnsCache.size > 5000) dnsCache.clear();
  dnsCache.set(host, { err, at: Date.now() });
  return err;
}

/** Throws an error flagged `addressNotAllowed` when the URL may not be fetched. */
export async function assertPublicUrl(url, lookup) {
  const reason = await publicUrlErrorAsync(url, lookup);
  if (reason) throw Object.assign(new Error(reason), { addressNotAllowed: true });
}

/** fetch() that follows redirects itself so every hop is checked. Matches
 *  fetch's rules for method changes and cross-origin credentials. */
export async function guardedFetch(target, init = {}, { fetchImpl = fetch, lookup } = {}) {
  let url = String(target);
  let { method = "GET", body } = init;
  const headers = new Headers(init.headers);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(url, lookup);
    const response = await fetchImpl(url, { ...init, method, body, headers, redirect: "manual" });
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
    await response.body?.cancel().catch(() => {});
    const next = new URL(location, url);
    if (next.origin !== new URL(url).origin) {
      for (const name of ["authorization", "cookie", "proxy-authorization"]) headers.delete(name);
    }
    const upper = method.toUpperCase();
    if ((response.status === 303 && upper !== "HEAD") || (response.status <= 302 && upper === "POST")) {
      method = "GET";
      body = undefined;
      for (const name of ["content-type", "content-length", "content-encoding", "content-language", "content-location"]) headers.delete(name);
    }
    url = next.href;
  }
  throw new TypeError("too many redirects");
}
