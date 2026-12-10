import { useL10n } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import { getExtraValueForDisplay } from "@banyan/core/items/extraField";
import { collectExtraKeys } from "../utils/extraFieldLines";
import { openDialogWindow } from "../utils/window";
import { createLogger } from "../utils/logger";

const log = createLogger("extra-value-column");

const t = useL10n(["mainWindow.ftl"]);

/** `dataKey` the column is registered under; unique per add-on. */
const COLUMN_DATA_KEY = "extraValue";

/** The item tree's column-picker popup, created on each header right-click. */
const COLUMN_PICKER_ID = "zotero-column-picker";

/**
 * What the column settings dialog reads from `window.arguments[0]`. Kept in
 * sync with `src/dialogs/extraValueColumnDialog.ts`; dialog scripts cannot be
 * imported by the main window (they register window listeners on load).
 */
type ColumnSettingsDialogIO = {
  key: string;
  suggestions: string[];
  result: string | null;
  deferred: {
    promise: Promise<void>;
    resolve: () => void;
  };
};

type ItemTreeLike = {
  tree?: unknown;
  getSortedItems?: () => Zotero.Item[];
  refreshAndMaintainSelection?: () => Promise<void> | void;
};

type ZoteroPaneLike = {
  itemsView?: ItemTreeLike;
};

type PaneWindow = Window & { ZoteroPane?: ZoteroPaneLike };

/**
 * Key returned by `Zotero.ItemTreeManager.registerColumn` for the current
 * registration. Zotero keys columns by `dataKey` and `unregisterColumn()`
 * needs the value the registration returned.
 */
let registeredColumnKey: string | false | null = null;

/** Key the "Extra value" column reads; edited in the preferences or the dialog. */
export const EXTRA_VALUE_COLUMN_KEY_PREF = "extraValueColumnKey" as const;

const columnMenuTeardowns = new WeakMap<Window, () => void>();

/** Key the column reads, as the user typed it ("" shows blank cells). */
export function getConfiguredExtraKey(): string {
  return String(getPref(EXTRA_VALUE_COLUMN_KEY_PREF) ?? "").trim();
}

/**
 * Column label: the localized name alone until a key is configured, then the
 * key is spelled out so the column picker shows what the column will display.
 */
function getColumnLabel(): string {
  const base = t("item-tree-extra-value-column");
  const key = getConfiguredExtraKey();
  return key ? `${base}: ${key}` : base;
}

/**
 * (Re)register the "Extra value" column. It is registered even without a key
 * so the user can enable it first and configure the key afterwards from the
 * column's own settings dialog. Re-registration drops the previous entry
 * because Zotero rejects a duplicate `dataKey`; the column's persisted state
 * (`width`, `hidden`, `sortDirection`) stays keyed by the same `dataKey`.
 */
export function refreshExtraValueColumn(): void {
  if (registeredColumnKey) {
    Zotero.ItemTreeManager.unregisterColumn(registeredColumnKey);
    registeredColumnKey = null;
  }

  registeredColumnKey = Zotero.ItemTreeManager.registerColumn({
    dataKey: COLUMN_DATA_KEY,
    label: getColumnLabel(),
    pluginID: addon.data.config.addonID,
    enabledTreeIDs: ["main"],
    width: "140",
    minWidth: 80,
    zoteroPersist: ["width", "hidden", "sortDirection"],
    dataProvider: (item) => {
      const key = getConfiguredExtraKey();
      if (!key) return "";
      return getExtraValueForDisplay(String(item.getField("extra") || ""), key);
    },
  });

  void refreshOpenItemTrees();
}

export function registerExtraValueColumn(): void {
  refreshExtraValueColumn();
}

/**
 * Attach the column's own "Column Settings" entry to the item tree's column
 * picker. Zotero builds that popup on every header right-click and exposes no
 * hook for per-column entries, so the target header is recorded from the
 * context-menu event and the entry is added while the popup fires
 * `popupshowing`. Listeners live on the window's document and are removed by
 * `unregisterExtraValueColumnMenu()`.
 */
export function registerExtraValueColumnMenu(win: Window): void {
  if (columnMenuTeardowns.has(win)) return;

  const doc = win.document;
  let headerCell: Element | null = null;

  const onContextMenu = (event: Event): void => {
    headerCell = findColumnCell(event.target);
  };

  const onPopupShowing = (event: Event): void => {
    const popup = event.target as Element | null;
    if (!popup || popup.id !== COLUMN_PICKER_ID) return;
    const cell = headerCell;
    headerCell = null;
    if (!cell || !registeredColumnKey) return;
    if (!cell.classList.contains(registeredColumnKey)) return;
    popup.appendChild(createColumnSettingsItem(doc));
  };

  // Capture phase: the item tree's React handler opens the picker from the
  // same contextmenu event, so the header must be recorded before that runs.
  doc.addEventListener("contextmenu", onContextMenu, true);
  doc.addEventListener("popupshowing", onPopupShowing, true);
  columnMenuTeardowns.set(win, () => {
    doc.removeEventListener("contextmenu", onContextMenu, true);
    doc.removeEventListener("popupshowing", onPopupShowing, true);
  });
}

export function unregisterExtraValueColumnMenu(win: Window): void {
  columnMenuTeardowns.get(win)?.();
  columnMenuTeardowns.delete(win);
}

/**
 * Detach the column menu listeners from every open main window.
 *
 * The menu hooks live on each window's `document`, but Zotero disables and
 * upgrades a plugin through `bootstrap.shutdown()` without unloading the main
 * windows, so `onMainWindowUnload` never runs for those paths. If shutdown
 * skips this, the next startup adds a second listener pair to the same
 * document: the old pair keeps the previous bundle alive and appends a
 * duplicate "Column Settings" entry to the picker on every reload.
 *
 * The teardown map is per-bundle module state, so this only removes listeners
 * this bundle registered; a stale window that already unloaded is a no-op.
 */
export function unregisterAllExtraValueColumnMenus(): void {
  for (const win of Zotero.getMainWindows()) {
    try {
      unregisterExtraValueColumnMenu(win);
    } catch (error) {
      // A window can be torn down between the enumeration and the removal;
      // the dead wrapper then throws on removeEventListener. One broken window
      // must not keep the remaining windows' listeners registered.
      log.error(`Failed to unregister the column menu on a main window`, error);
    }
  }
}

/**
 * The column header cell a context-menu event targets, or null when the click
 * was outside the header (or on its empty area). Zotero renders one `.cell`
 * per column inside `.virtualized-table-header` and puts the column's
 * `dataKey` in its class list.
 */
function findColumnCell(target: EventTarget | null): Element | null {
  const element = target as Element | null;
  if (!element || typeof element.closest !== "function") return null;
  return element.closest(".virtualized-table-header .cell");
}

function createColumnSettingsItem(doc: Document): XULMenuItemElement {
  const item = doc.createXULElement("menuitem");
  item.setAttribute("label", t("item-tree-extra-value-column-settings"));
  item.addEventListener("command", () => {
    const win = doc.defaultView;
    if (!win) return;
    void openExtraValueColumnSettings(win).catch((error: unknown) => {
      log.error("Failed to open the extra value column settings", error);
    });
  });
  return item;
}

/** Ask for the column's `extra` key, pre-filled with what is configured. */
export function promptExtraValueColumnKey(win: Window): Promise<string | null> {
  return new Promise((resolve) => {
    const io: ColumnSettingsDialogIO = {
      key: getConfiguredExtraKey(),
      suggestions: collectSuggestionKeys(win),
      result: null,
      deferred: {
        promise: Promise.resolve(),
        resolve: () => {
          resolve(io.result);
        },
      },
    };

    openDialogWindow(
      `chrome://${addon.data.config.addonRef}/content/extraValueColumnDialog.xhtml`,
      "modal,resizable=no",
      io,
    );
  });
}

async function openExtraValueColumnSettings(win: Window): Promise<void> {
  const key = await promptExtraValueColumnKey(win);
  // `null` means the dialog was cancelled; an empty string clears the key.
  if (key === null) return;
  if (key === getConfiguredExtraKey()) return;
  setPref(EXTRA_VALUE_COLUMN_KEY_PREF, key);
  // Re-register so the column label spells the new key out (or drops it).
  refreshExtraValueColumn();
}

/**
 * Keys present in the `extra` fields of the items the current item list shows,
 * the suggestion source for the settings dialog. Reading the row objects
 * avoids a database query: the tree has already loaded the visible items.
 */
function collectSuggestionKeys(win: Window): string[] {
  const pane = (win as PaneWindow).ZoteroPane;
  const items = pane?.itemsView?.getSortedItems?.() ?? [];
  return collectExtraKeys(extraTexts(items));
}

function* extraTexts(items: readonly Zotero.Item[]): Generator<string> {
  for (const item of items) {
    yield String(item.getField("extra") || "");
  }
}

/**
 * Redraw the open item trees: registering notifies Zotero about the column
 * list, but already rendered cells keep their old text until the tree refreshes.
 */
async function refreshOpenItemTrees(): Promise<void> {
  for (const win of Zotero.getMainWindows()) {
    const pane = (win as Window & { ZoteroPane?: ZoteroPaneLike })?.ZoteroPane;
    // The main window creates ItemTree asynchronously; refreshing before that
    // leaves Zotero's ItemTree with an undefined virtualized table.
    if (pane?.itemsView && "tree" in pane.itemsView && !pane.itemsView.tree) {
      continue;
    }
    await pane?.itemsView?.refreshAndMaintainSelection?.();
  }
}
