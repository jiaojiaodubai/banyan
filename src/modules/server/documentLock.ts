/*
 * memory: allow-module-map -- one promise slot per in-flight document/style,
 * and release()/the watchdog deletes the slot for its own key. The maps are
 * passed to the lock helpers, so the check cannot see the `.delete()`.
 */
import { getPref } from "../../utils/prefs";
import { createLogger } from "../../utils/logger";

const log = createLogger("server.document-lock");

const documentLocks = new Map<string, Promise<void>>();
const styleLocks = new Map<string, Promise<void>>();

const FALLBACK_LOCK_WATCHDOG_TIMEOUT_MS = 300000;

/**
 * Handle for a held lock.
 *
 * `release()` frees the lock for the next queued request. `forceReleased`
 * becomes `true` only when the watchdog gave up on a wedged operation and
 * released the lock on its behalf: the guarded operation must consult this
 * before writing anything back, because once it is set a *later* request may
 * already be running on the same key, and a stale write-back would race it.
 */
export type LockHandle = {
  release: () => void;
  readonly forceReleased: boolean;
};

/**
 * A lock is released only when the operation it guards settles, so an
 * operation that never settles (e.g. a user style script with an infinite loop
 * or an await that never resolves) would block its document/style queue for the
 * rest of the session and make every later request wait forever.
 *
 * Defaults to `progressTimeout` (5 minutes) so the plugin gives up at roughly
 * the same time the front-end does; `lockWatchdogTimeout` lets users tune it
 * independently.
 */
function getLockWatchdogTimeout(): number {
  const timeout = Number(getPref("lockWatchdogTimeout"));
  return Number.isFinite(timeout) && timeout > 0
    ? timeout
    : FALLBACK_LOCK_WATCHDOG_TIMEOUT_MS;
}

/**
 * One lock slot in a queue map.
 *
 * The entry is appended to the map immediately (so later callers see the slot
 * as taken), but the watchdog only starts once the operation actually owns the
 * lock. `start()` is idempotent so the queued and non-blocking paths share it.
 */
function createLockSlot(
  locks: Map<string, Promise<void>>,
  key: string,
  kind: "document" | "style",
) {
  let resolveLock!: () => void;
  const currentLock = new Promise<void>((resolve) => {
    resolveLock = resolve;
  });
  locks.set(key, currentLock);

  let released = false;
  let forceReleased = false;
  let watchdogId: ReturnType<typeof setTimeout> | null = null;

  const release = () => {
    if (released) {
      return;
    }
    released = true;
    if (watchdogId !== null) {
      clearTimeout(watchdogId);
      watchdogId = null;
    }
    resolveLock();

    if (locks.get(key) === currentLock) {
      locks.delete(key);
    }
  };

  const start = (): LockHandle => {
    // Force-release a wedged operation so queued requests can proceed. The
    // hung operation's own release stays a no-op, because releasing is
    // idempotent; `forceReleased` warns it not to write back once a later
    // request may have taken the lock.
    const timeout = getLockWatchdogTimeout();
    watchdogId = setTimeout(() => {
      forceReleased = true;
      log.error(
        `${kind} lock for "${key}" was held for ${timeout}ms; force-released to unblock queued requests`,
      );
      release();
    }, timeout);

    return {
      release,
      get forceReleased() {
        return forceReleased;
      },
    };
  };

  return { currentLock, start };
}

function createQueuedLock(
  locks: Map<string, Promise<void>>,
  key: string,
  kind: "document" | "style",
): Promise<LockHandle> {
  const previousLock = locks.get(key);
  const slot = createLockSlot(locks, key, kind);

  return (previousLock ?? Promise.resolve())
    .catch(() => {
      // Ignore errors from previous operations; the next request may proceed.
    })
    .then(() => slot.start());
}

/**
 * Try to take a lock without queueing.
 *
 * Returns `null` when another operation already owns this document/style. The
 * refresh handler uses this to answer 409 immediately instead of parking the
 * request behind a wedged generation (which would keep the word processor
 * frozen for the lock watchdog timeout).
 */
function tryAcquireLock(
  locks: Map<string, Promise<void>>,
  key: string,
  kind: "document" | "style",
): LockHandle | null {
  if (locks.has(key)) {
    return null;
  }
  return createLockSlot(locks, key, kind).start();
}

/**
 * Acquires a lock for the given document, ensuring serialized access.
 * All operations on the same document are queued and executed sequentially.
 */
export function acquireDocumentLock(documentId: string): Promise<LockHandle> {
  return createQueuedLock(documentLocks, documentId, "document");
}

export async function withDocumentLock<T>(
  documentId: string,
  operation: (lock: LockHandle) => Promise<T>,
): Promise<T> {
  const lock = await acquireDocumentLock(documentId);

  try {
    return await operation(lock);
  } finally {
    lock.release();
  }
}

export function acquireStyleLock(styleId: string): Promise<LockHandle> {
  return createQueuedLock(styleLocks, styleId, "style");
}

/** Non-blocking document lock: null when the document is already refreshing. */
export function tryAcquireDocumentLock(documentId: string): LockHandle | null {
  return tryAcquireLock(documentLocks, documentId, "document");
}

/** Non-blocking style lock: null when the style is already generating. */
export function tryAcquireStyleLock(styleId: string): LockHandle | null {
  return tryAcquireLock(styleLocks, styleId, "style");
}

const BUSY_WAIT_POLL_MS = 50;

function remainingMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

async function acquireWithin(
  tryAcquire: () => LockHandle | null,
  timeoutMs: number,
): Promise<LockHandle | null> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    const lock = tryAcquire();
    if (lock) {
      return lock;
    }
    const remaining = remainingMs(deadline);
    if (remaining <= 0) {
      return null;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(BUSY_WAIT_POLL_MS, remaining)),
    );
  }
}

/**
 * Wait for a document lock up to `timeoutMs`, then report busy.
 *
 * Refresh uses a short bounded wait instead of an immediate 409 so that a
 * normal overlapping action from an asynchronous host (for example WPS
 * inserting a bibliography while a refresh is finishing) can still complete.
 * The wait stays far below the 300 s watchdog and the official 15 s prompt.
 */
export function acquireDocumentLockWithin(
  documentId: string,
  timeoutMs: number,
): Promise<LockHandle | null> {
  return acquireWithin(() => tryAcquireDocumentLock(documentId), timeoutMs);
}

/** Bounded style-lock acquisition; see acquireDocumentLockWithin. */
export function acquireStyleLockWithin(
  styleId: string,
  timeoutMs: number,
): Promise<LockHandle | null> {
  return acquireWithin(() => tryAcquireStyleLock(styleId), timeoutMs);
}
