import { assert } from "chai";
import {
  refreshExtraValueColumn,
  registerExtraValueColumnMenu,
  unregisterAllExtraValueColumnMenus,
} from "../src/modules/extraValueColumn";
import { releaseMainWindowListeners } from "../src/hooks";
import { getPref, setPref } from "../src/utils/prefs";
import { config } from "../package.json";

type ItemTreeManager = typeof Zotero.ItemTreeManager;
type ColumnOptions = Parameters<ItemTreeManager["registerColumn"]>[0];

/** One recorded `addEventListener`/`removeEventListener` call. */
type ListenerRecord = {
  type: string;
  listener: EventListener;
  capture: boolean;
};

/**
 * The subset of `Document` the column menu touches. A record/remove pair lets
 * the test prove that every registration is paired without a real DOM.
 */
class FakeDocument {
  readonly added: ListenerRecord[] = [];
  readonly removed: ListenerRecord[] = [];

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    this.added.push({
      type,
      listener: listener as EventListener,
      capture: toCapture(options),
    });
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void {
    this.removed.push({
      type,
      listener: listener as EventListener,
      capture: toCapture(options),
    });
  }
}

function toCapture(options?: boolean | AddEventListenerOptions): boolean {
  return typeof options === "boolean" ? options : Boolean(options?.capture);
}

function createFakeWindow(): { win: Window; doc: FakeDocument } {
  const doc = new FakeDocument();
  const win = { document: doc } as unknown as Window;
  return { win, doc };
}

describe("extra value column registration", function () {
  const globals = globalThis as Record<string, unknown>;
  let previousAddon: unknown;
  let originalRegister: ItemTreeManager["registerColumn"];
  let originalUnregister: ItemTreeManager["unregisterColumn"];
  let registeredKey: string | null;
  let registrations: ColumnOptions[];
  let unregisterResults: boolean[];
  let previousPref: string;

  beforeEach(function () {
    const manager = Zotero.ItemTreeManager;
    // The test page does not define the plugin's `addon` global, which the
    // module reads for the plugin id.
    previousAddon = globals.addon;
    globals.addon = (Zotero as Record<string, unknown>)[config.addonInstance];
    previousPref = String(getPref("extraValueColumnKey") ?? "");

    originalRegister = manager.registerColumn;
    originalUnregister = manager.unregisterColumn;
    registeredKey = null;
    registrations = [];
    unregisterResults = [];
    // Stand-in for Zotero, which rejects a duplicate `dataKey` instead of
    // replacing it; the real registry is left untouched.
    manager.registerColumn = ((options: ColumnOptions) => {
      registrations.push(options);
      registeredKey = `test-key:${options.dataKey}`;
      return registeredKey;
    }) as ItemTreeManager["registerColumn"];
    manager.unregisterColumn = ((key: string) => {
      const removed = registeredKey === key;
      if (removed) {
        registeredKey = null;
      }
      unregisterResults.push(removed);
      return removed;
    }) as ItemTreeManager["unregisterColumn"];
  });

  afterEach(function () {
    const manager = Zotero.ItemTreeManager;
    manager.registerColumn = originalRegister;
    manager.unregisterColumn = originalUnregister;
    setPref("extraValueColumnKey", previousPref);
    globals.addon = previousAddon;
  });

  it("registers the column without a key and relabels it when a key is set", function () {
    const item = {
      getField: (field: string) =>
        field === "extra" ? "Type: Thesis\nStatus: Published" : "",
    } as unknown as Zotero.Item;

    setPref("extraValueColumnKey", "");
    refreshExtraValueColumn();
    assert.lengthOf(registrations, 1, "the column must exist without a key");
    assert.equal(registrations[0].dataKey, "extraValue");
    assert.notInclude(
      String(registrations[0].label),
      ":",
      "the label must not name a key that is not configured",
    );
    assert.equal(
      registrations[0].dataProvider?.(item, "extraValue"),
      "",
      "cells must be blank while no key is configured",
    );

    setPref("extraValueColumnKey", "Type");
    refreshExtraValueColumn();
    assert.lengthOf(registrations, 2);
    assert.include(String(registrations[1].label), "Type");
    assert.equal(registrations[1].dataProvider?.(item, "extraValue"), "Thesis");

    // Rebuilding must not be rejected as a duplicate registration.
    setPref("extraValueColumnKey", "Citation Key");
    refreshExtraValueColumn();
    assert.lengthOf(registrations, 3);
    assert.include(String(registrations[2].label), "Citation Key");
    assert.isTrue(
      unregisterResults.every((removed) => removed),
      "each rebuild must unregister the previous column",
    );

    setPref("extraValueColumnKey", "");
    refreshExtraValueColumn();
    assert.lengthOf(registrations, 4, "clearing the key keeps the column");
    assert.notInclude(String(registrations[3].label), ":");
  });

  describe("menu teardown", function () {
    let originalGetMainWindows: typeof Zotero.getMainWindows;

    beforeEach(function () {
      originalGetMainWindows = Zotero.getMainWindows;
    });

    afterEach(function () {
      Zotero.getMainWindows = originalGetMainWindows;
    });

    it("removes each window's document listeners exactly once", function () {
      const first = createFakeWindow();
      const second = createFakeWindow();
      Zotero.getMainWindows = (() => [first.win, second.win]) as never;

      registerExtraValueColumnMenu(first.win);
      registerExtraValueColumnMenu(second.win);

      for (const { doc } of [first, second]) {
        assert.deepEqual(
          doc.added.map((record) => [record.type, record.capture]),
          [
            ["contextmenu", true],
            ["popupshowing", true],
          ],
          "the menu hooks must be installed as capture-phase listeners",
        );
      }

      unregisterAllExtraValueColumnMenus();

      for (const { doc } of [first, second]) {
        assert.deepEqual(
          doc.removed,
          doc.added,
          "every registration must be removed with the same listener and capture flag",
        );
      }

      // A second shutdown path (or a window that already unloaded) must be a
      // no-op: nothing is registered in the WeakMap any more.
      unregisterAllExtraValueColumnMenus();
      for (const { doc } of [first, second]) {
        assert.lengthOf(
          doc.removed,
          2,
          "an unregistered window must not be touched",
        );
      }
    });

    it("does not stack a second listener pair on the same window", function () {
      const { win, doc } = createFakeWindow();
      Zotero.getMainWindows = (() => [win]) as never;

      registerExtraValueColumnMenu(win);
      registerExtraValueColumnMenu(win);
      assert.lengthOf(
        doc.added,
        2,
        "the WeakMap guard must keep registration idempotent",
      );

      unregisterAllExtraValueColumnMenus();
      assert.lengthOf(doc.removed, 2);
    });

    // The shutdown path Zotero uses for disable/upgrade: no window unload runs,
    // so the plugin has to release the document listeners itself.
    it("releases every window's listeners from the shutdown path", function () {
      const first = createFakeWindow();
      const second = createFakeWindow();
      Zotero.getMainWindows = (() => [first.win, second.win]) as never;

      registerExtraValueColumnMenu(first.win);
      registerExtraValueColumnMenu(second.win);

      releaseMainWindowListeners();

      for (const { doc } of [first, second]) {
        assert.deepEqual(
          doc.removed,
          doc.added,
          "the shutdown path must remove what startup registered",
        );
      }
    });
  });
});
