import type { RateLimit } from "./define-route";

/** Counts by window, per route and caller, in this process: enough for one instance. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Whether one more request is allowed, counting it. */
  allow(key: string, limit: RateLimit) {
    const now = this.now();
    const window = this.windows.get(key);
    if (window === undefined || now - window.start >= limit.seconds * 1000) {
      this.windows.set(key, { start: now, count: 1 });
      return true;
    }
    window.count += 1;
    return window.count <= limit.requests;
  }
}
