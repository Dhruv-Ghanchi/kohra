// Fixed-window limiter per client key. In-memory is enough for a single instance.
export function createLimiter({ limit, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return function allow(key) {
    const t = now();
    const e = hits.get(key);
    if (!e || t - e.start >= windowMs) {
      if (hits.size > 5000) hits.clear(); // bound memory under abuse
      hits.set(key, { start: t, count: 1 });
      return true;
    }
    e.count += 1;
    return e.count <= limit;
  };
}
