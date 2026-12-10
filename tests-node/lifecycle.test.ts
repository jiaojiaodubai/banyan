import { assert } from "chai";
import {
  acquireAll,
  createResourceScope,
  deferTimer,
  listen,
  type Teardown,
} from "../src/utils/lifecycle";

/** Minimal event target that records listeners the way a DOM node would. */
class RecordingTarget {
  readonly added: Array<[string, EventListenerOrEventListenerObject, unknown]> =
    [];
  readonly removed: Array<
    [string, EventListenerOrEventListenerObject, unknown]
  > = [];

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    this.added.push([type, listener, options]);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void {
    this.removed.push([type, listener, options]);
  }
}

function fail(message: string): Teardown {
  return () => {
    throw new Error(message);
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("resource lifecycle", function () {
  describe("resource scope", function () {
    it("runs teardowns once, newest first", function () {
      const scope = createResourceScope("test");
      const order: string[] = [];

      scope.defer(() => order.push("first"));
      scope.defer(() => order.push("second"));

      scope.dispose();
      scope.dispose();

      // Later resources may depend on earlier ones, so they are released first.
      assert.deepEqual(order, ["second", "first"]);
      assert.isTrue(scope.disposed);
      assert.equal(scope.size, 0);
    });

    it("keeps cleaning when one teardown throws", function () {
      const scope = createResourceScope("test");
      let released = 0;

      scope.defer(() => {
        released += 1;
      });
      scope.defer(fail("boom"));

      scope.dispose();

      assert.equal(released, 1, "a broken teardown must not skip the others");
    });

    it("releases a teardown acquired after dispose immediately", function () {
      const scope = createResourceScope("test");
      let lateAcquisitionReleased = 0;
      let lateReleaseRan = 0;

      scope.dispose();
      scope.defer(() => {
        lateAcquisitionReleased += 1;
      });

      assert.equal(
        lateAcquisitionReleased,
        1,
        "a late acquisition must not leak past the owner",
      );
      assert.equal(scope.size, 0);

      const explicit = scope.defer(() => {
        lateReleaseRan += 1;
      });
      assert.equal(lateReleaseRan, 1);
      assert.isFunction(explicit);
    });

    it("cancels one teardown without running it", function () {
      const scope = createResourceScope("test");
      let ran = 0;
      const teardown = scope.defer(() => {
        ran += 1;
      });

      scope.release(teardown);
      scope.release(teardown);
      scope.dispose();

      assert.equal(ran, 0);
      assert.equal(scope.size, 0);
    });

    // A teardown may hand a sibling to a longer-lived owner while `dispose()`
    // is walking the list. Splicing the array being walked would then run one
    // teardown twice and skip another.
    it("runs each teardown once when one releases a sibling", function () {
      const scope = createResourceScope("test");
      const order: string[] = [];

      // Acquired first, so it is disposed last.
      const first = scope.defer(() => {
        order.push("first");
      });
      scope.defer(() => {
        order.push("second");
        scope.release(first);
      });
      scope.defer(() => {
        order.push("third");
      });

      scope.dispose();

      assert.deepEqual(
        order,
        ["third", "second", "first"],
        "every teardown must run exactly once, newest first",
      );
      assert.equal(scope.size, 0);
    });
  });

  describe("listen", function () {
    it("removes the exact listener with the same capture flag", function () {
      const target = new RecordingTarget();
      const listener = (): void => undefined;

      const teardown = listen(target, "popupshowing", listener, true);
      assert.lengthOf(target.added, 1);
      assert.deepEqual(target.added[0], ["popupshowing", listener, true]);

      teardown();
      assert.deepEqual(target.removed[0], ["popupshowing", listener, true]);
    });

    it("accepts options objects and keeps the capture bit", function () {
      const target = new RecordingTarget();
      const listener = (): void => undefined;

      listen(target, "contextmenu", listener, { capture: true });
      listen(target, "popupshowing", listener, { once: true });

      // Options are passed through on add; only the capture bit can be
      // repeated on remove, so that is what the teardown must carry.
      assert.equal(
        (target.added[0][2] as AddEventListenerOptions).capture,
        true,
      );
      assert.equal((target.added[1][2] as AddEventListenerOptions).once, true);

      target.removed.length = 0;
      listen(target, "contextmenu", listener, { capture: true })();
      listen(target, "popupshowing", listener, { once: true })();

      assert.isTrue(target.removed[0][2]);
      assert.isFalse(Boolean(target.removed[1][2]));
    });
  });

  describe("deferTimer", function () {
    it("runs the callback when it is not cancelled", async function () {
      let runs = 0;
      deferTimer(() => {
        runs += 1;
      }, 5);
      await sleep(25);
      assert.equal(runs, 1);
    });

    it("does not run a callback cancelled by its owner", async function () {
      let runs = 0;
      const cancel = deferTimer(() => {
        runs += 1;
      }, 5);
      cancel();
      await sleep(25);
      assert.equal(runs, 0);
    });
  });

  describe("leak scenario: repeated create/dispose cycles", function () {
    it("leaves no listener behind after many window-like scopes", function () {
      const target = new RecordingTarget();
      const listener = (): void => undefined;

      for (let cycle = 0; cycle < 100; cycle += 1) {
        const scope = createResourceScope("window");
        scope.defer(listen(target, "contextmenu", listener, true));
        scope.defer(listen(target, "popupshowing", listener, true));
        scope.dispose();
      }

      assert.equal(target.added.length, 200);
      assert.equal(
        target.removed.length,
        target.added.length,
        "every registration in a disposed scope must have a matching removal",
      );
    });
  });

  describe("acquireAll", function () {
    class Closeable {
      closed = false;

      constructor(
        readonly name: string,
        private readonly closedOrder: string[],
      ) {}

      close(): void {
        this.closed = true;
        this.closedOrder.push(this.name);
      }
    }

    function opener(
      name: string,
      closedOrder: string[],
      throwOnOpen = false,
    ): () => Closeable {
      return () => {
        if (throwOnOpen) {
          throw new Error(`cannot open ${name}`);
        }
        return new Closeable(name, closedOrder);
      };
    }

    it("returns every opened resource in acquisition order", function () {
      const closed: string[] = [];
      const acquired = acquireAll([
        opener("first", closed),
        opener("second", closed),
      ]);

      assert.deepEqual(
        acquired.map((resource) => resource.name),
        ["first", "second"],
      );
      assert.isEmpty(closed, "a successful acquisition closes nothing");
    });

    it("closes the resources opened before a failure and rethrows", function () {
      const closed: string[] = [];
      const failure = new Error("third open failed");
      const openers = [
        opener("first", closed),
        opener("second", closed),
        () => {
          throw failure;
        },
        opener("fourth", closed),
      ];

      let thrown: unknown;
      try {
        acquireAll(openers);
      } catch (error) {
        thrown = error;
      }
      assert.strictEqual(
        thrown,
        failure,
        "the original error must reach the caller",
      );
      assert.deepEqual(
        closed,
        ["first", "second"],
        "already-opened resources close in acquisition order",
      );
      assert.isFalse(closed.includes("fourth"), "later openers never ran");
    });

    it("keeps unwinding when a rollback close throws", function () {
      const closed: string[] = [];
      const failure = new Error("open failed");
      const acquired: Closeable[] = [];

      assert.throws(() =>
        acquireAll([
          () => {
            const resource = new Closeable("first", closed);
            acquired.push(resource);
            return resource;
          },
          () => {
            const resource = new Closeable("second", closed);
            resource.close = () => {
              throw new Error("close failed too");
            };
            acquired.push(resource);
            return resource;
          },
          () => {
            throw failure;
          },
        ]),
      );

      assert.deepEqual(closed, ["first"]);
      assert.isTrue(acquired[0].closed);
    });
  });
});
