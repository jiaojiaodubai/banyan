/**
 * Put a hard, caller-controlled deadline on an async operation.
 *
 * `Promise.race` alone leaves the losing promise running: for a child process
 * that means the process and everything it holds (a style editor's full source
 * text, a window realm) stay alive after the caller has given up. This helper
 * runs an `onTimeout` cleanup and rejects with a recognizable error, so the
 * caller can both stop the work and report a timeout.
 */

/** Rejection reason of `withHardTimeout()`; `instanceof` works across the app. */
export class AsyncTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Operation timed out after ${timeoutMs} ms`);
    this.name = "AsyncTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Await `task`, but give up after `timeoutMs` and run `onTimeout` first.
 *
 * The timer is always cleared, also when the task settles normally, so a
 * frequent operation does not leave a firing timer per call behind. A cleanup
 * error is swallowed: the timeout is what the caller must see.
 */
export async function withHardTimeout<T>(
  task: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => {
        try {
          onTimeout?.();
        } catch {
          // The timeout itself is the failure the caller needs to handle.
        }
        reject(new AsyncTimeoutError(timeoutMs));
      },
      Math.max(0, timeoutMs),
    );
  });

  try {
    return await Promise.race([task, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
