/**
 * Pair every registration with its teardown at the point of registration.
 *
 * A leak in this plugin has almost always the same shape: something is added to
 * a long-lived object (a main-window document, a host notifier, a module-level
 * map, a window, the process table) and the matching removal lives somewhere
 * else — in a shutdown hook that forgot it, after an `await` that can be
 * skipped, or in no place at all. The removal is then only correct for the
 * happy path that the author had in mind while writing it.
 *
 * A `ResourceScope` inverts that: the code that acquires a resource also
 * declares how to release it, in the same statement, and one `dispose()` owns
 * all of them. It is the hand-rolled equivalent of VS Code's `DisposableStore`
 * (`src/vs/base/common/lifecycle.ts`); the host does not ship an equivalent for
 * chrome windows and the plugin targets Firefox 115, which predates `using` /
 * `DisposableStack` in the runtime. Scopes nest: a dialog scope disposes into
 * the window scope that opened it, and so on.
 *
 * Usage rules (see `docs/RESOURCE_LIFECYCLE.md`):
 * - the owner of the shortest lifetime that can hold the resource creates the
 *   scope and is the only caller of `dispose()`;
 * - registration and teardown are written together through `listen()` /
 *   `deferTimer()` or a `defer()` immediately next to the acquisition;
 * - a `defer()` that arrives after `dispose()` runs immediately, so an async
 *   continuation racing the owner's teardown still cleans up.
 */

import { createLogger } from "./logger";

const log = createLogger("lifecycle");

/** A function that releases one acquired resource; must tolerate repeats. */
export type Teardown = () => void;

export interface ResourceScope {
  /** Whether `dispose()` has run; late `defer()` calls release immediately. */
  readonly disposed: boolean;
  /** Number of teardowns still owned by the scope (debug/diagnostics). */
  readonly size: number;
  /**
   * Own `teardown` until `dispose()`. Returns the same function, so a caller
   * can hand it to `release()` and drop the cleanup without running it.
   */
  defer(teardown: Teardown): Teardown;
  /** Remove a teardown without running it; no-op when already released. */
  release(teardown: Teardown): void;
  /** Run every remaining teardown once, in reverse order; idempotent. */
  dispose(): void;
}

/**
 * Create a scope. `label` only appears in log lines for teardowns that throw;
 * pass the resource owner ("prefs-pane", "document-items-dialog") so a
 * misbehaving teardown is attributable.
 */
export function createResourceScope(label = "scope"): ResourceScope {
  const teardowns: Teardown[] = [];
  let disposed = false;

  const runOne = (teardown: Teardown): void => {
    try {
      teardown();
    } catch (error) {
      // One broken teardown must not keep the others registered: that is how a
      // window close turns one wrong cleanup into a whole tree of leaks.
      log.error(`Teardown failed in ${label}`, error);
    }
  };

  return {
    get disposed() {
      return disposed;
    },
    get size() {
      return teardowns.length;
    },
    defer(teardown) {
      if (disposed) {
        // The owner is already gone; whatever was acquired after teardown must
        // not outlive this call, so release it now instead of leaking it.
        runOne(teardown);
        return teardown;
      }
      teardowns.push(teardown);
      return teardown;
    },
    release(teardown) {
      const index = teardowns.lastIndexOf(teardown);
      if (index !== -1) {
        teardowns.splice(index, 1);
      }
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      // Detach the list before running it: a teardown may hand a sibling to a
      // longer-lived owner through `release()`, and splicing the array being
      // walked would run one teardown twice and skip another.
      const pending = teardowns.splice(0, teardowns.length);
      // Reverse order: resources acquired later may depend on earlier ones
      // (a table row needs its table, a table needs its root).
      for (let index = pending.length - 1; index >= 0; index -= 1) {
        runOne(pending[index]);
      }
    },
  };
}

/** The DOM surface `listen()` needs; both `Window` and `Document` fit it. */
type ListenerTarget = {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
};

/**
 * Add an event listener and return its removal. The same listener, type and
 * capture flag are passed to `removeEventListener`, so callers cannot drift
 * (the classic bug is a capture-phase add removed without the flag).
 */
export function listen(
  target: ListenerTarget,
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
): Teardown {
  const capture = typeof options === "boolean" ? options : options?.capture;
  target.addEventListener(type, listener, options);
  return () => target.removeEventListener(type, listener, capture);
}

/**
 * `setTimeout` whose pending callback is cancelled by the returned teardown.
 * A delayed action that opens or mutates something must not run after the
 * owner that scheduled it has closed (see the progress-bar incident).
 */
export function deferTimer(callback: () => void, delayMs: number): Teardown {
  const timer = setTimeout(callback, delayMs) as unknown as number;
  return () => clearTimeout(timer);
}

/**
 * Run several acquisitions as one unit: if a later opener throws, close the
 * resources already opened in the order they were acquired and rethrow the
 * original error.
 *
 * This is the missing trap between `defer()` (which handles resources acquired
 * one by one) and APIs that acquire a list of objects in a single expression,
 * like the four Gecko streams of the HTTPS proxy bridge. There, an exception
 * on the third `openInputStream()` left the first two streams and the target
 * transport to garbage collection, while the caller only saw the error and
 * closed the client half.
 */
export function acquireAll<T extends { close(): void }>(
  openers: ReadonlyArray<() => T>,
): T[] {
  const acquired: T[] = [];
  try {
    for (const open of openers) {
      acquired.push(open());
    }
    return acquired;
  } catch (error) {
    for (const resource of acquired) {
      try {
        resource.close();
      } catch {
        // The peer may already have closed its half; the original error is the
        // one the caller has to see.
      }
    }
    throw error;
  }
}
