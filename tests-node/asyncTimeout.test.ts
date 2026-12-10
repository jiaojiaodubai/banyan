import { assert } from "chai";
import { AsyncTimeoutError, withHardTimeout } from "../src/utils/asyncTimeout";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("withHardTimeout", function () {
  it("passes a normal result through", async function () {
    const result = await withHardTimeout(Promise.resolve("done"), 100);

    assert.equal(result, "done");
  });

  it("rejects with AsyncTimeoutError and runs the cleanup on timeout", async function () {
    let cleaned = 0;
    const never = new Promise<string>(() => {
      // Intentionally never settles.
    });

    let thrown: unknown;
    try {
      await withHardTimeout(never, 20, () => {
        cleaned += 1;
      });
    } catch (error) {
      thrown = error;
    }

    assert.instanceOf(thrown, AsyncTimeoutError);
    assert.equal((thrown as AsyncTimeoutError).timeoutMs, 20);
    assert.equal(cleaned, 1, "the timeout must release the work it timed out");
  });

  it("does not fire the timeout callback after an early result", async function () {
    let cleaned = 0;

    await withHardTimeout(
      delay(10).then(() => "fast"),
      50,
      () => {
        cleaned += 1;
      },
    );
    // Wait past the deadline the helper armed.
    await delay(80);

    assert.equal(cleaned, 0, "the timer must be cleared when the task wins");
  });

  it("keeps the original rejection of a task that fails first", async function () {
    const failure = new Error("task failed");

    let thrown: unknown;
    try {
      await withHardTimeout(Promise.reject(failure), 100);
    } catch (error) {
      thrown = error;
    }

    assert.strictEqual(thrown, failure);
  });

  it("times out even when the task would settle later, and ignores a throwing cleanup", async function () {
    let settledLater = false;

    let thrown: unknown;
    try {
      await withHardTimeout(
        delay(200).then(() => {
          settledLater = true;
          return "late";
        }),
        20,
        () => {
          throw new Error("cleanup failed");
        },
      );
    } catch (error) {
      thrown = error;
    }

    assert.instanceOf(thrown, AsyncTimeoutError);
    await delay(250);
    assert.isTrue(settledLater, "the loser keeps running; the caller does not");
  });
});
