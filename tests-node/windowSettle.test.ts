import { assert } from "chai";
import {
  settleWhenDialogCloses,
  type DialogCloseWatchWindow,
} from "../src/utils/window";

type RecordedListener = {
  listener: EventListener;
  once: boolean;
};

/**
 * Minimal window: the DOM surface `settleWhenDialogCloses()` observes, plus
 * manual `unload` dispatch and a settable document id, so the test can model
 * `about:blank` navigation exactly.
 */
class FakeDialogWindow {
  documentId = "";
  closed = false;
  readonly listeners = new Map<string, RecordedListener[]>();

  get document(): { documentElement: { id: string } } {
    return { documentElement: { id: this.documentId } };
  }

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const once = typeof options === "object" && Boolean(options.once);
    const registered = this.listeners.get(type) ?? [];
    registered.push({ listener: listener as EventListener, once });
    this.listeners.set(type, registered);
  }

  /** Number of listeners still registered for `type`. */
  count(type: string): number {
    return this.listeners.get(type)?.length ?? 0;
  }

  /** Dispatch an event the way the platform would, honouring `once`. */
  dispatch(type: string): void {
    const registered = [...(this.listeners.get(type) ?? [])];
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter(
        (record) => !registered.includes(record) || !record.once,
      ),
    );
    for (const record of registered) {
      record.listener.call(this, new Event(type));
    }
  }
}

/** Counts settle calls; a real opener resolves a promise that is idempotent. */
function createSettleCounter(): { settle: () => void; calls: number } {
  const state = {
    calls: 0,
    settle: () => {
      state.calls += 1;
    },
  };
  return state;
}

function watch(
  win: FakeDialogWindow,
  settle: () => void,
  dialogDocumentId = "banyan-document-items-dialog",
): void {
  settleWhenDialogCloses(
    win as unknown as DialogCloseWatchWindow,
    dialogDocumentId,
    settle,
  );
}

describe("settleWhenDialogCloses", function () {
  it("ignores the about:blank unload and settles on the dialog unload", function () {
    const win = new FakeDialogWindow();
    const counter = createSettleCounter();
    watch(win, counter.settle);

    // `about:blank` unloads while the window navigates to the dialog.
    win.dispatch("unload");
    assert.equal(counter.calls, 0, "navigation must not settle the opener");
    assert.equal(
      win.count("unload"),
      1,
      "the watcher must re-arm for the real document",
    );

    win.documentId = "banyan-document-items-dialog";
    win.closed = true;
    win.dispatch("unload");

    assert.equal(counter.calls, 1, "the real close settles the opener");
    assert.equal(win.count("unload"), 0, "the one-shot watcher is gone");
  });

  it("settles when the dialog document unloads without a preceding unload", function () {
    const win = new FakeDialogWindow();
    const counter = createSettleCounter();
    // The about:blank unload can happen before the watcher is attached.
    win.documentId = "banyan-document-items-dialog";
    watch(win, counter.settle);

    win.closed = true;
    win.dispatch("unload");

    assert.equal(counter.calls, 1);
  });

  it("settles a window closed before its dialog document loaded", function () {
    const win = new FakeDialogWindow();
    const counter = createSettleCounter();
    watch(win, counter.settle);

    // Closed while still on about:blank: no dialog document will ever unload,
    // so the opener must not be left waiting.
    win.closed = true;
    win.dispatch("unload");

    assert.equal(counter.calls, 1);
  });

  it("keeps waiting when unload fires before the dialog document renders", function () {
    const win = new FakeDialogWindow();
    const counter = createSettleCounter();
    watch(win, counter.settle);

    // A second document-load unload (e.g. a redirect) is still not a close.
    win.dispatch("unload");
    win.dispatch("unload");
    assert.equal(counter.calls, 0);
    assert.equal(win.count("unload"), 1);

    win.documentId = "banyan-document-items-dialog";
    win.closed = true;
    win.dispatch("unload");
    assert.equal(counter.calls, 1);
  });
});
