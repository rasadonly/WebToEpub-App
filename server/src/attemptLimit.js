// Counts wrong attempts per visitor and shuts the door for a while after too many.
export function createAttemptLimit(max, windowMs, now = Date.now) {
  const seen = new Map(); // key -> { count, since }
  const current = (key) => {
    const entry = seen.get(key);
    if (entry && now() - entry.since > windowMs) seen.delete(key);
    return seen.get(key);
  };
  return {
    blocked: (key) => (current(key)?.count || 0) >= max,
    fail(key) {
      const entry = current(key) || { count: 0, since: now() };
      entry.count++;
      seen.delete(key);
      seen.set(key, entry);
      if (seen.size > 5000) seen.delete(seen.keys().next().value);
    },
    clear: (key) => seen.delete(key),
  };
}
