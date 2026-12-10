import { assert } from "chai";
import { LruMap } from "../src/utils/lruMap";

describe("LruMap", function () {
  it("evicts the least recently used entry when full", function () {
    const map = new LruMap<string, number>(2);
    map.set("a", 1);
    map.set("b", 2);
    map.set("c", 3);

    assert.equal(map.size, 2);
    assert.isUndefined(map.get("a"));
    assert.equal(map.get("b"), 2);
    assert.equal(map.get("c"), 3);
  });

  it("counts a read as a use, so the read entry survives", function () {
    const map = new LruMap<string, number>(2);
    map.set("a", 1);
    map.set("b", 2);
    // Touch "a": "b" becomes the oldest.
    assert.equal(map.get("a"), 1);
    map.set("c", 3);

    assert.isUndefined(map.get("b"));
    assert.equal(map.get("a"), 1);
    assert.equal(map.get("c"), 3);
  });

  it("replacing an existing key refreshes its recency without growing", function () {
    const map = new LruMap<string, number>(2);
    map.set("a", 1);
    map.set("b", 2);
    map.set("a", 10);
    map.set("c", 3);

    assert.equal(map.size, 2);
    assert.equal(map.get("a"), 10);
    assert.isUndefined(map.get("b"));
  });

  it("reports every evicted entry to onEvict", function () {
    const evicted: Array<[string, number]> = [];
    const map = new LruMap<string, number>(1, {
      onEvict: (key, value) => evicted.push([key, value]),
    });
    map.set("a", 1);
    map.set("b", 2);

    assert.deepEqual(evicted, [["a", 1]]);
  });

  it("skips protected entries and evicts the oldest evictable one", function () {
    const protectedKeys = new Set(["a"]);
    const map = new LruMap<string, number>(2, {
      canEvict: (key) => !protectedKeys.has(key),
    });
    map.set("a", 1);
    map.set("b", 2);
    map.set("c", 3);

    assert.equal(map.size, 2, "a protected entry is not counted as evictable");
    assert.equal(map.get("a"), 1);
    assert.isUndefined(map.get("b"));
    assert.equal(map.get("c"), 3);
  });

  it("grows past the limit when every entry is protected", function () {
    const protectedKeys = new Set(["a", "b", "c"]);
    const map = new LruMap<string, number>(2, {
      canEvict: (key) => !protectedKeys.has(key),
    });
    map.set("a", 1);
    map.set("b", 2);
    map.set("c", 3);

    assert.equal(map.size, 3, "nothing safe to evict, so nothing is dropped");

    // Once a protection is lifted, the next insertion trims back to the limit,
    // evicting the oldest unprotected entry first.
    protectedKeys.delete("b");
    map.set("d", 4);
    assert.equal(map.size, 2);
    assert.isUndefined(map.get("b"));
    assert.deepEqual(Array.from(map.keys()).sort(), ["a", "c"]);
  });

  it("keeps no entries with a non-positive capacity", function () {
    const evicted: string[] = [];
    const map = new LruMap<string, number>(0, {
      onEvict: (key) => evicted.push(key),
    });
    map.set("a", 1);
    map.set("b", 2);

    assert.equal(map.size, 0);
    assert.isUndefined(map.get("a"));
    assert.deepEqual(evicted, ["a", "b"]);
  });

  it("supports delete, clear, keys and values in recency order", function () {
    const map = new LruMap<string, number>(3);
    map.set("a", 1);
    map.set("b", 2);
    map.set("c", 3);
    assert.deepEqual(Array.from(map.keys()), ["a", "b", "c"]);
    assert.deepEqual(Array.from(map.values()), [1, 2, 3]);

    assert.isTrue(map.delete("b"));
    assert.isFalse(map.delete("b"));
    assert.deepEqual(Array.from(map.values()), [1, 3]);

    map.get("a");
    assert.deepEqual(Array.from(map.keys()), ["c", "a"]);

    map.clear();
    assert.equal(map.size, 0);
    assert.deepEqual(Array.from(map.values()), []);
  });
});
