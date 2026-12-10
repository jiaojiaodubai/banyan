import { assert } from "chai";
import { onPrefsWindowLoad } from "../src/modules/preferences";
import type { StyleFile } from "../typings/styleIndex";
import { config } from "../package.json";

/**
 * The preferences pane's table helper is created through the plugin's global
 * `ztoolkit`; the test page does not define it, so stub the one constructor
 * `updatePrefsUI()` uses and count how often it runs.
 */
class FakeSelection {
  readonly selected = new Set<number>();

  isSelected(index: number): boolean {
    return this.selected.has(index);
  }

  select(index: number): void {
    this.selected.clear();
    this.selected.add(index);
  }

  toggleSelect(index: number): void {
    if (!this.selected.delete(index)) this.selected.add(index);
  }

  clearSelection(): void {
    this.selected.clear();
  }
}

class FakeVirtualizedTable {
  static constructions = 0;
  static invalidations = 0;
  static lastSelection: FakeSelection | undefined;

  readonly treeInstance: {
    selection: FakeSelection;
    invalidate: () => void;
  };

  setContainerId(_id: string): this {
    return this;
  }

  setProp(..._args: unknown[]): this {
    return this;
  }

  render(_selectId?: number, onfulfilled?: (value: unknown) => unknown): this {
    onfulfilled?.(undefined);
    return this;
  }

  constructor(_win: Window) {
    FakeVirtualizedTable.constructions += 1;
    const selection = new FakeSelection();
    this.treeInstance = {
      selection,
      invalidate: () => {
        FakeVirtualizedTable.invalidations += 1;
      },
    };
    FakeVirtualizedTable.lastSelection = selection;
  }
}

type PrefsData = NonNullable<typeof addon.data.prefs>;

type FakePrefsWindow = {
  win: Window;
  dispatchUnload: () => void;
};

function createPrefsWindow(): FakePrefsWindow {
  const listeners = new Map<string, EventListener[]>();
  const win = {
    closed: false,
    frameElement: null,
    document: {
      querySelector: () => null,
      getElementById: () => null,
    },
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
    ) {
      const registered = listeners.get(type) ?? [];
      registered.push(listener as EventListener);
      listeners.set(type, registered);
    },
    removeEventListener() {
      // The pane only ever adds one unload listener; nothing removes it.
    },
  } as unknown as Window;
  return {
    win,
    dispatchUnload: () => {
      for (const listener of listeners.get("unload") ?? []) {
        listener.call(win, new Event("unload"));
      }
    },
  };
}

function injectedStyle(): StyleFile {
  return {
    id: "test-injected-style",
    title: "Injected style",
    description: "",
    citationType: "intext-citation",
    updated: "2024-01-01T00:00:00Z",
    filename: "test-injected-style.js",
  } as StyleFile;
}

describe("preferences style table", function () {
  const globals = globalThis as Record<string, unknown>;
  let previousAddon: unknown;
  let previousZtoolkit: unknown;
  let previousPrefs: PrefsData | undefined;

  beforeEach(function () {
    previousAddon = globals.addon;
    globals.addon = (Zotero as Record<string, unknown>)[config.addonInstance];
    const data = (globals.addon as typeof addon).data;
    previousPrefs = data.prefs;
    data.prefs = undefined;
    previousZtoolkit = globals.ztoolkit;
    globals.ztoolkit = { VirtualizedTable: FakeVirtualizedTable };
    FakeVirtualizedTable.constructions = 0;
    FakeVirtualizedTable.invalidations = 0;
  });

  afterEach(function () {
    const data = (globals.addon as typeof addon).data;
    data.prefs = previousPrefs;
    globals.addon = previousAddon;
    globals.ztoolkit = previousZtoolkit;
  });

  // Every index rebuild (import, delete, a style-editor save) calls
  // `updatePrefsUI()` again. The toolkit's `render()` never unmounts its React
  // root, so a second helper would stack another table on the same container
  // and pin the previous window/helper chain.
  it("reuses the table and only rebuilds its rows", async function () {
    const fake = createPrefsWindow();
    const data = (globals.addon as typeof addon).data;

    await onPrefsWindowLoad(fake.win);
    assert.equal(
      FakeVirtualizedTable.constructions,
      1,
      "the first load creates the table",
    );
    const prefs = data.prefs as PrefsData;
    const helper = prefs.tableHelper;
    assert.isNotNull(helper);
    assert.equal(
      prefs.rows.length,
      data.styles.files.size,
      "the rows mirror the style index",
    );

    // A rebuild after the index changed (the import/delete path).
    const style = injectedStyle();
    data.styles.files.set(style.id, style);
    try {
      await onPrefsWindowLoad(fake.win);

      assert.equal(
        FakeVirtualizedTable.constructions,
        1,
        "a rebuild must reuse the mounted table instead of stacking a root",
      );
      assert.equal(
        data.prefs?.tableHelper,
        helper,
        "the helper must stay the same instance",
      );
      assert.isAtLeast(
        FakeVirtualizedTable.invalidations,
        1,
        "reused table must be invalidated to show the new rows",
      );
      assert.includeMembers(
        data.prefs!.rows.map((row) => row.id),
        [style.id],
        "the rebuilt rows must reflect the new index",
      );
    } finally {
      data.styles.files.delete(style.id);
    }
  });

  it("drops the pane reference when the preferences window closes", async function () {
    const fake = createPrefsWindow();
    const data = (globals.addon as typeof addon).data;

    await onPrefsWindowLoad(fake.win);
    assert.isDefined(data.prefs);

    fake.dispatchUnload();
    assert.isUndefined(
      data.prefs,
      "a closed pane must not keep its window and table alive",
    );
  });

  // The selection is stored by row index. Once a rebuild can reuse the table,
  // a delete or import shifts the rows underneath it, and the next Delete key
  // would act on whichever style inherited the index instead of the one the
  // user selected.
  it("keeps the selection on the same style when rows shift", async function () {
    const fake = createPrefsWindow();
    const data = (globals.addon as typeof addon).data;
    const saved = new Map(data.styles.files);
    const makeStyle = (id: string): StyleFile => ({
      ...injectedStyle(),
      id,
      title: id,
      filename: `${id}.js`,
    });

    data.styles.files.clear();
    data.styles.files.set("sel-a", makeStyle("sel-a"));
    data.styles.files.set("sel-b", makeStyle("sel-b"));
    data.styles.files.set("sel-c", makeStyle("sel-c"));

    try {
      await onPrefsWindowLoad(fake.win);
      const selection = FakeVirtualizedTable.lastSelection!;
      assert.deepEqual(
        data.prefs!.rows.map((row) => row.id),
        ["sel-a", "sel-b", "sel-c"],
      );

      // Keep both selected styles when the first row disappears.
      selection.select(1);
      selection.toggleSelect(2);
      data.styles.files.delete("sel-a");
      await onPrefsWindowLoad(fake.win);

      assert.deepEqual(
        data.prefs!.rows.map((row) => row.id),
        ["sel-b", "sel-c"],
        "the rows shifted up",
      );
      assert.deepEqual(
        Array.from(selection.selected),
        [0, 1],
        "the selection must follow the style, not the old row index",
      );
      assert.equal(
        data.prefs!.rows[0].id,
        "sel-b",
        "and it must point at the style the user selected",
      );

      // Deleting the selected style drops the selection instead of leaving it
      // on the row that took its place.
      selection.select(0);
      data.styles.files.delete("sel-b");
      await onPrefsWindowLoad(fake.win);
      assert.deepEqual(
        Array.from(selection.selected),
        [],
        "a deleted style must not leave a selection on another row",
      );
    } finally {
      data.styles.files.clear();
      for (const [id, entry] of saved) {
        data.styles.files.set(id, entry);
      }
    }
  });

  it("builds a new table for a different preferences window", async function () {
    const first = createPrefsWindow();
    const second = createPrefsWindow();
    const data = (globals.addon as typeof addon).data;

    await onPrefsWindowLoad(first.win);
    assert.equal(FakeVirtualizedTable.constructions, 1);
    const firstHelper = data.prefs!.tableHelper;

    await onPrefsWindowLoad(second.win);
    assert.equal(
      FakeVirtualizedTable.constructions,
      2,
      "a helper is bound to its window; a new pane needs its own table",
    );
    assert.notEqual(
      data.prefs!.tableHelper,
      firstHelper,
      "the old pane's helper must not be rendered into the new pane",
    );
    assert.equal(data.prefs!.window, second.win);
  });
});
