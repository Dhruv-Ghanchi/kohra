// Fixed-window process-local limiter. Edge enforcement is still required when scaling out.
export function createLimiter({ limit, windowMs, now = () => Date.now(), maxEntries = 5000 }) {
  const hits = new Map();
  let nextSweep = 0;
  return function allow(key) {
    const t = now();
    const id = String(key ?? 'unknown');
    const entry = hits.get(id);
    if (entry && t - entry.start < windowMs) {
      entry.count += 1;
      return entry.count <= limit;
    }
    if (entry) hits.delete(id);

    if (hits.size >= maxEntries) {
      if (t >= nextSweep) {
        for (const [storedKey, storedEntry] of hits) {
          if (t - storedEntry.start >= windowMs) hits.delete(storedKey);
        }
        nextSweep = t + Math.min(windowMs, 1000);
      }
      if (hits.size >= maxEntries) return false;
    }

    hits.set(id, { start: t, count: 1 });
    return true;
  };
}
