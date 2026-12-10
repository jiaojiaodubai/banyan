import { assert } from "chai";
import { StyleInstanceCache } from "../src/utils/styleInstanceCache";

/** A stand-in for a parsed style instance; identity is all the cache cares about. */
function instance(label: string): { label: string } {
  return { label };
}

describe("style instance cache", function () {
  it("returns an instance cached under the current index epoch", function () {
    const cache = new StyleInstanceCache<{ label: string }>();
    const style = instance("style-a");

    cache.set("style-a", style, 7);

    assert.strictEqual(cache.get("style-a", 7), style);
  });

  it("drops an instance cached under an older epoch", function () {
    const cache = new StyleInstanceCache<{ label: string }>();

    cache.set("style-a", instance("style-a"), 7);

    assert.isUndefined(cache.get("style-a", 8));
    // The stale entry is gone, so a later read with the current epoch starts
    // from the file instead of resurrecting the old instance.
    assert.isUndefined(cache.get("style-a", 7));
  });

  it("returns undefined when nothing is cached for the style", function () {
    const cache = new StyleInstanceCache<{ label: string }>();

    assert.isUndefined(cache.get("unknown-style", 0));
  });

  it("replaces an instance when the same style is cached again", function () {
    const cache = new StyleInstanceCache<{ label: string }>();
    const first = instance("first");
    const second = instance("second");

    cache.set("style-a", first, 1);
    cache.set("style-a", second, 2);

    assert.strictEqual(cache.get("style-a", 2), second);
    assert.isUndefined(cache.get("style-a", 1));
  });

  it("drops a deleted style under any epoch", function () {
    const cache = new StyleInstanceCache<{ label: string }>();
    cache.set("style-a", instance("style-a"), 3);

    assert.isTrue(cache.delete("style-a"));
    assert.isUndefined(
      cache.get("style-a", 3),
      "a deleted style must not be served from the cache",
    );
    assert.isUndefined(
      cache.get("style-a", 4),
      "a later epoch must not resurrect the instance either",
    );
  });

  it("reports whether delete removed an entry", function () {
    const cache = new StyleInstanceCache<{ label: string }>();
    cache.set("style-a", instance("style-a"), 1);

    assert.isTrue(cache.delete("style-a"));
    assert.isFalse(cache.delete("style-a"), "deleting twice is a no-op");
    assert.isFalse(cache.delete("never-cached"));
  });

  it("clears every cached instance", function () {
    const cache = new StyleInstanceCache<{ label: string }>();
    cache.set("style-a", instance("style-a"), 1);
    cache.set("style-b", instance("style-b"), 1);

    cache.clear();

    assert.isUndefined(cache.get("style-a", 1));
    assert.isUndefined(cache.get("style-b", 1));
  });
});
