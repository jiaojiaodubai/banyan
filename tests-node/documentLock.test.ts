import { assert } from "chai";

import {
  acquireDocumentLock,
  acquireDocumentLockWithin,
  tryAcquireDocumentLock,
  tryAcquireStyleLock,
} from "../src/modules/server/documentLock";

describe("server document locks", function () {
  // documentLock reads the watchdog pref when a lock starts; other suites
  // install and remove their own Zotero stubs, so keep ours per test.
  beforeEach(function () {
    (globalThis as { Zotero?: unknown }).Zotero = {
      Prefs: {
        get: () => 300000,
        set: () => undefined,
      },
    };
  });

  afterEach(function () {
    delete (globalThis as { Zotero?: unknown }).Zotero;
  });

  it("answers busy instead of queueing a second refresh", function () {
    const first = tryAcquireDocumentLock("doc-busy");
    assert.isNotNull(first);

    assert.isNull(tryAcquireDocumentLock("doc-busy"));

    first!.release();
    const afterRelease = tryAcquireDocumentLock("doc-busy");
    assert.isNotNull(afterRelease);
    afterRelease!.release();
  });

  it("keeps document and style locks independent", function () {
    const documentLock = tryAcquireDocumentLock("doc-a");
    const styleLock = tryAcquireStyleLock("style-a");
    assert.isNotNull(documentLock);
    assert.isNotNull(styleLock);

    // A different document may start even while style-a generates...
    const otherDocument = tryAcquireDocumentLock("doc-b");
    assert.isNotNull(otherDocument);
    // ...but a second request for the same style must fail fast.
    assert.isNull(tryAcquireStyleLock("style-a"));

    otherDocument!.release();
    styleLock!.release();
    documentLock!.release();
  });

  it("force-releases a lock after the watchdog fires", async function () {
    (globalThis as { Zotero?: unknown }).Zotero = {
      Prefs: {
        get: () => 30,
        set: () => undefined,
      },
    };
    const lock = tryAcquireDocumentLock("doc-watchdog");
    assert.isNotNull(lock);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.isTrue(lock!.forceReleased);
    lock!.release();
  });

  it("waits for a short budget then reports busy", async function () {
    const first = tryAcquireDocumentLock("doc-wait");
    assert.isNotNull(first);

    const started = Date.now();
    assert.isNull(await acquireDocumentLockWithin("doc-wait", 80));
    assert.isAtLeast(Date.now() - started, 60);

    first!.release();
  });

  it("acquires once the holder releases within the budget", async function () {
    const first = tryAcquireDocumentLock("doc-wait2");
    assert.isNotNull(first);

    setTimeout(() => first!.release(), 30);
    const lock = await acquireDocumentLockWithin("doc-wait2", 500);
    assert.isNotNull(lock);
    lock!.release();
  });

  it("still queues blocking acquisitions behind the holder", async function () {
    const first = tryAcquireDocumentLock("doc-queue");
    assert.isNotNull(first);

    let released = false;
    const queued = acquireDocumentLock("doc-queue").then((lock) => {
      released = true;
      return lock;
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.isFalse(released, "queued acquisition must wait for the holder");

    first!.release();
    const second = await queued;
    assert.isTrue(released);
    second.release();
  });
});
