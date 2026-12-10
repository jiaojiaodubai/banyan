import { assert } from "chai";
import { RateLimiter } from "../src/modules/server/rateLimit";

/** Rate limiter with an explicit clock, so window tests do not sleep. */
function createLimiter(
  overrides: Partial<{
    windowMs: number;
    maxRequests: number;
    maxBuckets: number;
  }> = {},
): { limiter: RateLimiter; advance: (ms: number) => void } {
  let now = 1_000;
  const limiter = new RateLimiter({
    windowMs: 10_000,
    maxRequests: 2,
    maxBuckets: 100,
    now: () => now,
    ...overrides,
  });
  return {
    limiter,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("rate limiter", function () {
  it("allows requests up to the limit inside one window", function () {
    const { limiter } = createLimiter();

    assert.isTrue(limiter.check("a"));
    assert.isTrue(limiter.check("a"));
    assert.isFalse(limiter.check("a"));
    assert.isFalse(limiter.check("a"));
  });

  it("resets a key when its window expires", function () {
    const { limiter, advance } = createLimiter();

    assert.isTrue(limiter.check("a"));
    assert.isTrue(limiter.check("a"));
    assert.isFalse(limiter.check("a"));

    advance(10_000);
    assert.isTrue(limiter.check("a"));
    assert.isTrue(limiter.check("a"));
    assert.isFalse(limiter.check("a"));
  });

  it("keeps different keys independent", function () {
    const { limiter } = createLimiter({ maxRequests: 1 });

    assert.isTrue(limiter.check("a"));
    assert.isTrue(limiter.check("b"));
    assert.isFalse(limiter.check("a"));
    assert.isFalse(limiter.check("b"));
    assert.equal(limiter.size, 2);
  });

  it("prunes expired buckets on every check", function () {
    const { limiter, advance } = createLimiter({ maxRequests: 1 });

    limiter.check("a");
    limiter.check("b");
    assert.equal(limiter.size, 2);

    advance(10_000);
    limiter.check("c");

    assert.equal(limiter.size, 1, "expired buckets must be dropped");
  });

  it("caps the number of tracked buckets", function () {
    const { limiter } = createLimiter({ maxBuckets: 3 });

    for (let index = 0; index < 20; index += 1) {
      limiter.check(`attacker-key-${index}`);
    }

    assert.equal(limiter.size, 3, "attacker-chosen keys must not grow the map");
    // The map still works for a fresh key after the cap is exercised.
    assert.isTrue(limiter.check("another-key"));
    assert.equal(limiter.size, 3);
  });

  it("evicts the oldest bucket when the cap is reached", function () {
    const { limiter } = createLimiter({ maxBuckets: 2, maxRequests: 1 });

    assert.isTrue(limiter.check("first"));
    assert.isTrue(limiter.check("second"));
    assert.isTrue(limiter.check("third"));

    assert.equal(limiter.size, 2);
    // "first" was dropped, so a later request for it starts a new window.
    assert.isTrue(limiter.check("first"));
  });

  it("clears every bucket", function () {
    const { limiter } = createLimiter();
    limiter.check("a");
    limiter.check("b");
    assert.equal(limiter.size, 2);

    limiter.clear();
    assert.equal(limiter.size, 0);
  });

  it("normalizes unusable options instead of throwing", function () {
    const limiter = new RateLimiter({
      windowMs: 0,
      maxRequests: 0,
      maxBuckets: 0,
      now: () => 0,
    });

    assert.equal(limiter.windowMs, 1);
    assert.equal(limiter.maxRequests, 1);
    assert.equal(limiter.maxBuckets, 1);
    assert.isTrue(limiter.check("a"));
    assert.equal(limiter.size, 1);
  });
});
