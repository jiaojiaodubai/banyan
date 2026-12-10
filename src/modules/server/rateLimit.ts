/**
 * Bounded fixed-window rate limiter.
 *
 * The Banyan server derives a rate-limit key from request headers before the
 * request is authenticated, so any peer can mint new keys (a fresh `Origin`, an
 * arbitrary client name). A plain `Map` therefore grows without bound unless
 * expired buckets are pruned and the bucket count is capped; this class does
 * both on every check.
 */

export type RateLimiterOptions = {
  /** Window length in milliseconds. */
  windowMs: number;
  /** Requests allowed per key per window. */
  maxRequests: number;
  /** Hard cap on tracked keys; the oldest window is dropped first. */
  maxBuckets: number;
  /** Clock, injectable for tests. */
  now?: () => number;
};

type RateLimitBucket = {
  windowStartedAt: number;
  count: number;
};

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

export class RateLimiter {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly maxBuckets: number;

  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly now: () => number;

  constructor(options: RateLimiterOptions) {
    this.windowMs = Math.max(1, Math.floor(options.windowMs) || 1);
    this.maxRequests = positiveInteger(options.maxRequests, 1);
    this.maxBuckets = positiveInteger(options.maxBuckets, 1);
    this.now = options.now ?? (() => Date.now());
  }

  /** Number of tracked keys (never exceeds `maxBuckets`). */
  get size(): number {
    return this.buckets.size;
  }

  /**
   * Count one request for `key`. Expired buckets are pruned first, then the
   * least recently created bucket is dropped if the map is at its cap, so the
   * map stays bounded even for attacker-chosen keys.
   */
  check(key: string): boolean {
    const now = this.now();
    this.pruneExpired(now);

    const bucket = this.buckets.get(key);
    if (!bucket || now - bucket.windowStartedAt >= this.windowMs) {
      this.makeRoom();
      this.buckets.set(key, { windowStartedAt: now, count: 1 });
      return true;
    }

    bucket.count += 1;
    return bucket.count <= this.maxRequests;
  }

  /** Drop every bucket (plugin shutdown; tests). */
  clear(): void {
    this.buckets.clear();
  }

  private pruneExpired(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.windowStartedAt >= this.windowMs) {
        this.buckets.delete(key);
      }
    }
  }

  private makeRoom(): void {
    while (this.buckets.size >= this.maxBuckets) {
      const oldest = this.buckets.keys().next();
      if (oldest.done) {
        return;
      }
      this.buckets.delete(oldest.value);
    }
  }
}
