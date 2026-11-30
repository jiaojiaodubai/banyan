import { assert } from "chai";
import { refreshExtraValueColumn } from "../src/modules/extraValueColumn";
import { getPref, setPref } from "../src/utils/prefs";
import { config } from "../package.json";

type ItemTreeManager = typeof Zotero.ItemTreeManager;
type ColumnOptions = Parameters<ItemTreeManager["registerColumn"]>[0];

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
});
