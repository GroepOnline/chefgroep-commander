export class RateLimiter {
  constructor() {
    /** @type {Map<string, number[]>} */
    this.events = new Map();
  }

  tryConsume(key, limit, windowMs = 60_000, now = Date.now()) {
    if (limit == null || limit === Infinity || limit <= 0) return true;
    const stamps = this.events.get(key) || [];
    const cutoff = now - windowMs;
    const kept = stamps.filter((t) => t > cutoff);
    if (kept.length >= limit) {
      this.events.set(key, kept);
      return false;
    }
    kept.push(now);
    this.events.set(key, kept);
    return true;
  }
}
