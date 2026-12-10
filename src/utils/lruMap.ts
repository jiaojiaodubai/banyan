/**
 * A `Map` with a least-recently-used admission limit.
 *
 * Session-scoped caches keyed by an external id (a document path, a window, a
 * file) tend to grow for the lifetime of the process even though only a few
 * entries are used at once. This map caps the live entries: reading or writing
 * an entry makes it the most recently used, and an insertion past the limit
 * evicts the oldest still-evictable entry.
 *
 * `canEvict` lets the owner protect entries that are currently in use (for
 * example the document whose row the user has selected). When every entry is
 * protected the map temporarily grows past its limit instead of dropping one
 * that is still needed; the next insertion that finds an evictable entry
 * brings it back to size.
 */

export type LruMapOptions<K, V> = {
  /**
   * Called when the map itself drops an entry the owner no longer holds: a
   * capacity eviction, or a `set()` on a zero-capacity map. Explicit
   * `delete()`/`clear()` mean the owner still holds the value and releases its
   * external state there, so they do not call this.
   */
  onEvict?: (key: K, value: V) => void;
  /** Entries for which this returns `false` are skipped by eviction. */
  canEvict?: (key: K, value: V) => boolean;
};

/**
 * Map with least-recently-used eviction.
 *
 * `get()` counts as a use (and reorders), `values()`/`keys()` do not.
 * `maxEntries` below 1 keeps the map empty: `set()` reports the entry as
 * evicted immediately instead of retaining unbounded state.
 */
export class LruMap<K, V> {
  /** Maximum number of entries, as given to the constructor (clamped to >= 0). */
  readonly maxEntries: number;

  private readonly entries = new Map<K, V>();
  private readonly onEvict?: (key: K, value: V) => void;
  private readonly canEvict: (key: K, value: V) => boolean;

  constructor(maxEntries: number, options: LruMapOptions<K, V> = {}) {
    this.maxEntries = Number.isFinite(maxEntries)
      ? Math.max(0, Math.floor(maxEntries))
      : 0;
    this.onEvict = options.onEvict;
    this.canEvict = options.canEvict ?? (() => true);
  }

  /** Number of entries currently held (may exceed the limit while protected). */
  get size(): number {
    return this.entries.size;
  }

  /** Read an entry, marking it as the most recently used. */
  get(key: K): V | undefined {
    if (!this.entries.has(key)) {
      return undefined;
    }
    const value = this.entries.get(key) as V;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  /** Insert or replace an entry, marking it as the most recently used. */
  set(key: K, value: V): void {
    if (this.maxEntries < 1) {
      // A zero-capacity map is a disabled cache: report the entry as evicted so
      // the owner does not retain it elsewhere.
      this.onEvict?.(key, value);
      return;
    }
    // Re-insert so the entry becomes the newest, not the position it held.
    this.entries.delete(key);
    this.entries.set(key, value);
    this.evictOverflow();
  }

  /**
   * Drop one entry. The caller holds the value, so it is responsible for
   * releasing any external state; `onEvict` is not called.
   */
  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  /**
   * Drop every entry without running `onEvict`; used when the owner is
   * discarding the whole cache (for example on shutdown).
   */
  clear(): void {
    this.entries.clear();
  }

  /** Keys in recency order: oldest first. */
  keys(): MapIterator<K> {
    return this.entries.keys();
  }

  /** Values in recency order: oldest first. */
  values(): MapIterator<V> {
    return this.entries.values();
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxEntries) {
      let victimKey: K | undefined;
      let victimValue: V | undefined;
      let found = false;
      for (const [key, value] of this.entries) {
        if (!this.canEvict(key, value)) {
          continue;
        }
        victimKey = key;
        victimValue = value as V;
        found = true;
        break;
      }
      if (!found) {
        // Every entry is protected; keep them and let a later insertion retry.
        return;
      }
      this.entries.delete(victimKey as K);
      this.onEvict?.(victimKey as K, victimValue as V);
    }
  }
}
