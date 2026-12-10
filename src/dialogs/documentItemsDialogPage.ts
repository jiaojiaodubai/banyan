/*
 * memory: allow-module-map -- this file is its own window bundle, so
 * `rowByItem` lives exactly as long as the open dialog; each load rebuilds it
 * from the rows and the close path unloads the surrogate items it holds.
 */
import type { InaccessibleItemInfo } from "../modules/inaccessibleItems";

import { unloadSurrogateItems } from "../modules/documentItemsSurrogates";

import { applyZoteroUIProperties } from "../utils/uiProperties";

import { useL10n } from "../utils/locale";

import {
  buildDocumentItemsRows,
  readDocumentItemsIO,
  type DocumentItemsRepairAction,
} from "./documentItemsDialog";

const t = useL10n(["documentItemsDialog.ftl"]);

type Row = InaccessibleItemInfo;

type PendingKind = "import" | "document-only";

type ItemTreeColumn = {
  dataKey: string;

  label?: string;

  hidden?: boolean;

  showInColumnPicker?: boolean;

  width?: number;

  minWidth?: number;

  sortable?: boolean;

  renderCell?: (...args: any[]) => Element;
};

const TREE_ID = "banyan-document-items";

let io = readDocumentItemsIO();

let rows: Row[] = [];

let rowByItem = new Map<Zotero.Item, Row>();

let itemsView: _ZoteroTypes.CollectionViewItemTree | null = null;

let selectedItems = new Set<Zotero.Item>();

const pending = new Map<string, PendingKind>();

let rowSerial = 0;

let settled = false;

/**
 * Release a collection tree's host observers and DOM. Split out from
 * `disposeItemsView()` so `initTree()` can unregister a view it just created
 * when the window closed while the tree was being initialized.
 */
function unregisterItemsView(
  view: _ZoteroTypes.CollectionViewItemTree | null,
): void {
  if (!view) {
    return;
  }
  try {
    (view as unknown as { unregister?: () => void }).unregister?.();
  } catch {
    // Best-effort notifier cleanup.
  }
}

function disposeItemsView(): void {
  if (!itemsView) {
    return;
  }
  unregisterItemsView(itemsView);
  itemsView = null;
}

/**
 * Settle the opener when the window really goes away.
 *
 * Registered at module scope, before `init()` reaches its first `await`: a
 * window closed while the item tree is still initializing must still resolve
 * the word processor's request and unregister the host observers. Registering
 * it after `await initTree()` would leave both a dead tree and a hung opener.
 */
window.addEventListener("unload", () => {
  rejectOrResolve(null);
});

function rejectOrResolve(actions: DocumentItemsRepairAction[] | null): void {
  if (settled) {
    return;
  }
  disposeItemsView();
  // The fabricated rows outlive the window unless they leave Zotero's item
  // cache too; release them before the opener continues.
  unloadSurrogateItems(rowByItem.keys());
  rowByItem = new Map();
  selectedItems = new Set();

  settled = true;

  io?.deferred.resolve(actions);
}

function selectedRows(): Row[] {
  return Array.from(selectedItems)

    .map((item) => rowByItem.get(item))

    .filter((row): row is Row => Boolean(row));
}

function reasonLabel(reason: InaccessibleItemInfo["reason"]): string {
  return t(`document-items-dialog-reason-${reason}`);
}

function pendingLabel(kind: PendingKind): string {
  return t(`document-items-dialog-pending-${kind}`);
}

function setPending(kind: PendingKind): void {
  for (const row of selectedRows()) {
    pending.set(row.uri, kind);
  }

  renderPendingState();
}

function updateToolbar(): void {
  renderSummary();

  const importButton =
    document.querySelector<HTMLButtonElement>("#import-selected");

  if (importButton) {
    importButton.disabled = selectedRows().length === 0;
  }

  const documentOnlyButton = document.querySelector<HTMLButtonElement>(
    "#document-only-selected",
  );

  if (documentOnlyButton) {
    documentOnlyButton.disabled = selectedRows().length === 0;
  }

  const applyButton = document.querySelector<HTMLButtonElement>("#apply");

  if (applyButton) {
    applyButton.disabled = rows.length === 0;
  }

  const selectAll = document.querySelector<HTMLInputElement>("#select-all");
  if (selectAll) {
    selectAll.checked = rows.length > 0 && selectedItems.size === rows.length;
    selectAll.indeterminate =
      selectedItems.size > 0 && selectedItems.size < rows.length;
  }
}

function renderSummary(): void {
  const summary = document.querySelector<HTMLElement>("#summary");
  const importNote = document.querySelector<HTMLElement>("#import-note");
  const importCount = rows.filter(
    (row) => pending.get(row.uri) === "import" && !row.canRestore,
  ).length;
  if (importNote) {
    importNote.textContent =
      importCount > 0
        ? t("document-items-dialog-import-note", {
            args: { count: importCount },
          })
        : "";
  }

  if (!summary) {
    return;
  }

  summary.textContent =
    rows.length === 0
      ? t("document-items-dialog-empty")
      : t("document-items-dialog-summary", {
          args: {
            total: rows.length,

            willNew: rows.filter(
              (row) => pending.get(row.uri) === "import" && !row.canRestore,
            ).length,

            willRestore: rows.filter(
              (row) =>
                pending.get(row.uri) === "import" && Boolean(row.canRestore),
            ).length,

            kept: rows.filter((row) => pending.get(row.uri) === "document-only")
              .length,
          },
        });
}

function renderPendingState(): void {
  const view = itemsView as unknown as {
    refresh?: (options?: { restoreSelection?: boolean }) => Promise<void>;
  };

  updateToolbar();

  if (!view?.refresh) {
    return;
  }

  void view

    .refresh({ restoreSelection: true })

    .catch((error) => Zotero.logError(error as Error))

    .finally(() => updateToolbar());
}

function createSurrogateItem(row: Row, index: number): Zotero.Item {
  const raw = row.cite.item as unknown as Record<string, unknown>;

  const itemType =
    typeof raw.itemType === "string" && raw.itemType
      ? raw.itemType
      : "document";

  let item: Zotero.Item;

  try {
    item = new Zotero.Item(itemType as any);
  } catch {
    item = new Zotero.Item("document");
  }

  // CollectionViewItemTree keys rows by item.id and may look items up through

  // Zotero.Items. Register the surrogate in the item cache under a synthetic

  // identity so it behaves like a normal (not yet persisted) item row.

  item.libraryID = Zotero.Libraries.userLibraryID;

  // The public id/key setters are mutually exclusive for a new DataObject.

  // This surrogate is never saved, so fill the internal identifiers directly

  // and register it in the Items cache for the tree's lookups.

  (item as unknown as { _id: number })._id = 2_000_000_000 + index;

  (item as unknown as { _key: string })._key =
    Zotero.Utilities.randomString(8).toUpperCase();

  try {
    Zotero.Items.registerObject(item);
  } catch {
    // Older hosts may not expose registerObject; getItems() still supplies the

    // object to the tree.
  }

  const fields: Array<[string, unknown]> = [
    ["title", raw.title],

    ["date", raw.date],

    ["url", raw.url],

    ["DOI", raw.DOI],

    ["publisher", raw.publisher],

    ["publicationTitle", raw.publicationTitle],

    ["conferenceName", raw.conferenceName],
  ];

  for (const [field, value] of fields) {
    if (typeof value === "string" && value) {
      try {
        item.setField(field, value);
      } catch {
        // Unsupported field for this item type; native columns are optional.
      }
    }
  }

  const creators = Array.isArray(raw.creators) ? raw.creators : [];

  creators.slice(0, 20).forEach((rawCreator, index) => {
    if (!rawCreator || typeof rawCreator !== "object") {
      return;
    }

    const creator = rawCreator as Record<string, unknown>;

    const creatorType = (
      typeof creator.creatorType === "string" ? creator.creatorType : "author"
    ) as any;

    try {
      if (typeof creator.name === "string") {
        item.setCreator(index, { name: creator.name, creatorType });
      } else {
        item.setCreator(index, {
          firstName:
            typeof creator.firstName === "string" ? creator.firstName : "",

          lastName:
            typeof creator.lastName === "string" ? creator.lastName : "",

          creatorType,
        });
      }
    } catch {
      // Skip an invalid creator; the title and reason remain usable.
    }
  });

  // Give the tree a stable identity without adding it to the library.

  (item as unknown as { cslURIs?: string[] }).cslURIs = [row.uri];

  (item as unknown as { cslItemID?: string }).cslItemID =
    `banyan-document-item-${row.contextId}-${row.uri}`;

  return item;
}

function makeCollectionTreeRow(items: Zotero.Item[]) {
  const libraryID = Zotero.Libraries?.userLibraryID ?? 1;

  return {
    // Fresh id per refresh: CollectionViewItemTree skips a row update when

    // the new row id equals the old one.

    id: `banyan-document-items-row-${++rowSerial}`,

    view: {},

    ref: { libraryID },

    visibilityGroup: "",

    isSearchMode: () => true,

    isSearch: () => true,

    isLibrary: () => false,

    isCollection: () => false,

    isPublications: () => false,

    isDuplicates: () => false,

    isFeeds: () => false,

    isFeedsOrFeed: () => false,

    // The repair list intentionally contains trashed items. Asking the item

    // tree to include trashed rows keeps deleted citations visible next to

    // inaccessible ones.

    isTrash: () => true,

    isShare: () => false,

    getItems: async () => items,

    setSearch: () => undefined,
  };
}

function renderExtraCell(
  _index: number,

  data: string,

  column: ItemTreeColumn,

  _isFirstColumn?: boolean,

  doc: Document = document,
): Element {
  const cell = doc.createElement("span");

  cell.className = `cell ${column.dataKey}`;

  const label = doc.createElement("span");

  label.className = "label";

  label.textContent = data ?? "";

  cell.append(label);

  cell.title = data ?? "";

  return cell;
}

function getExtraField(item: Zotero.Item, key: string): string | undefined {
  const row = rowByItem.get(item);

  if (!row) {
    return undefined;
  }

  if (key === "banyanReason") {
    return reasonLabel(row.reason);
  }

  if (key === "banyanStatus") {
    const kind = pending.get(row.uri);
    if (!kind) {
      return "";
    }
    if (kind === "import") {
      return row.canRestore
        ? t("document-items-dialog-pending-import-restore")
        : t("document-items-dialog-pending-import-new");
    }
    return pendingLabel(kind);
  }

  return undefined;
}

async function initTree(): Promise<void> {
  const container = document.querySelector<HTMLElement>("#items-tree");

  if (!container) {
    return;
  }

  try {
    const loader = window.require;

    const CollectionViewItemTree = loader("zotero/collectionViewItemTree");

    const { COLUMNS } = loader("zotero/itemTreeColumns") as {
      COLUMNS: ItemTreeColumn[];
    };

    const columns: ItemTreeColumn[] = COLUMNS.map((column) => ({
      ...column,

      hidden: !["title", "firstCreator", "date"].includes(column.dataKey),
    }));

    columns.push(
      {
        dataKey: "banyanReason",

        label: t("document-items-dialog-col-reason"),

        hidden: false,

        showInColumnPicker: false,

        width: 170,

        minWidth: 150,

        sortable: true,

        renderCell: renderExtraCell,
      },

      {
        dataKey: "banyanStatus",

        label: t("document-items-dialog-col-status"),

        hidden: false,

        showInColumnPicker: false,

        width: 100,

        minWidth: 80,

        sortable: true,

        renderCell: renderExtraCell,
      },
    );

    const view = (await CollectionViewItemTree.init(container, {
      id: TREE_ID,

      dragAndDrop: false,

      columnPicker: true,

      regularOnly: false,

      multiSelect: true,

      columns,

      getExtraField,

      onSelectionChange: () => {
        selectedItems = new Set(itemsView?.getSelectedItems?.() ?? []);

        updateToolbar();
      },
    })) as _ZoteroTypes.CollectionViewItemTree;

    // The window can close while the tree is being created: the unload handler
    // has already run with `itemsView` still null, so this continuation owns
    // the just-built tree and must unregister it instead of installing it.
    if (window.closed || settled) {
      unregisterItemsView(view);
      return;
    }

    itemsView = view;
  } catch (error) {
    Zotero.logError(error as Error);
  }
}

async function refreshItems(): Promise<void> {
  if (!itemsView) {
    return;
  }

  // Release the previous batch of fabricated rows from Zotero's item cache
  // before registering the next one.
  unloadSurrogateItems(rowByItem.keys());

  rowByItem = new Map();

  const items = rows.map((row, index) => {
    const item = createSurrogateItem(row, index);

    rowByItem.set(item, row);

    return item;
  });

  selectedItems = new Set();

  try {
    await itemsView.changeCollectionTreeRow(makeCollectionTreeRow(items));
  } catch (error) {
    Zotero.logError(error as Error);
  }

  // The window may have closed while the tree changed; its observers are gone
  // with `disposeItemsView()` from the unload handler.
  if (window.closed || settled) {
    disposeItemsView();
    return;
  }

  updateToolbar();
}

async function loadRows(): Promise<void> {
  if (!io) {
    return;
  }

  try {
    rows = await buildDocumentItemsRows(io.contexts);

    if (window.closed || settled) {
      disposeItemsView();
      return;
    }

    pending.clear();

    for (const row of rows) {
      pending.set(row.uri, "document-only");
    }

    rowByItem = new Map();

    renderSummary();

    await refreshItems();

    if (window.closed || settled) {
      disposeItemsView();
    }
  } catch (error) {
    Zotero.logError(error as Error);

    const summary = document.querySelector<HTMLElement>("#summary");

    if (summary) {
      summary.textContent = t("document-items-dialog-load-failed");
    }
  }
}

function applyActions(): void {
  const imports: string[] = [];

  const actions: DocumentItemsRepairAction[] = [];

  for (const [uri, kind] of pending) {
    if (kind === "import") {
      imports.push(uri);
    } else {
      actions.push({ kind, uri });
    }
  }

  if (imports.length > 0) {
    actions.push({ kind: "import", uris: imports });
  }

  rejectOrResolve(actions);

  window.close();
}

async function init(): Promise<void> {
  try {
    applyZoteroUIProperties();

    io = readDocumentItemsIO();

    if (!io) {
      window.close();

      return;
    }

    await initTree();

    // The tree is the first await: a window closed in the meantime has already
    // run the unload handler with `itemsView` null, so release whatever
    // `initTree()` managed to acquire before touching a dead document.
    if (window.closed || settled) {
      disposeItemsView();

      return;
    }

    document
      .querySelector("#select-all")
      ?.addEventListener("change", (event: Event) => {
        const checked = (event.target as HTMLInputElement).checked;
        const selection = itemsView?.selection as
          { clearSelection?: () => void; selectAll?: () => void } | undefined;
        if (checked) {
          selection?.selectAll?.();
        } else {
          selection?.clearSelection?.();
        }
      });

    document

      .querySelector("#import-selected")

      ?.addEventListener("click", () => setPending("import"));

    document

      .querySelector("#document-only-selected")

      ?.addEventListener("click", () => setPending("document-only"));

    document.addEventListener("keydown", (event) => {
      const keyEvent = event as KeyboardEvent;

      const target = keyEvent.target as HTMLElement | null;

      if (target?.closest("input, textarea, [contenteditable]")) {
        return;
      }

      if (
        (keyEvent.ctrlKey || keyEvent.metaKey) &&
        keyEvent.key.toLowerCase() === "a"
      ) {
        keyEvent.preventDefault();

        (
          itemsView?.selection as { selectAll?: () => void } | undefined
        )?.selectAll?.();
      }
    });

    document.querySelector("#apply")?.addEventListener("click", applyActions);

    document.querySelector("#cancel")?.addEventListener("click", () => {
      rejectOrResolve(null);

      window.close();
    });

    renderSummary();

    await loadRows();

    if (window.closed || settled) {
      disposeItemsView();
    }
  } catch (error) {
    // A synchronous init failure or a failed row load must still settle the
    // opener's request and close the window: otherwise the word processor
    // waits forever and the host observers stay alive behind a dead document.
    Zotero.logError(error as Error);

    rejectOrResolve(null);

    if (!window.closed) {
      window.close();
    }
  }
}

window.addEventListener("load", () => {
  void init();
});
