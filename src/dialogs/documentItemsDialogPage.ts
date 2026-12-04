import type {
  ColumnOptions,
  VirtualizedTableHelper,
} from "zotero-plugin-toolkit";
import type { InaccessibleItemInfo } from "../modules/inaccessibleItems";
import { applyZoteroUIProperties } from "../utils/uiProperties";
import { useL10n } from "../utils/locale";
import {
  buildDocumentItemsRows,
  readDocumentItemsIO,
  type DocumentItemsRepairAction,
} from "./documentItemsDialog";

const t = useL10n(["documentItemsDialog.ftl"]);

type Row = InaccessibleItemInfo & { ignored: boolean };
type PendingKind = "import" | "ignore" | "unignore";
type TableSelection = {
  selected: Set<number>;
  clearSelection: () => void;
  selectAll: () => void;
};

const TABLE_ID = "banyan-document-items";

let io = readDocumentItemsIO();
let rows: Row[] = [];
let selected = new Set<number>();
const pending = new Map<string, PendingKind>();
let tableHelper: VirtualizedTableHelper | null = null;
let settled = false;

function rejectOrResolve(actions: DocumentItemsRepairAction[] | null): void {
  if (settled) {
    return;
  }
  settled = true;
  io?.deferred.resolve(actions);
}

function tableSelection(): TableSelection | null {
  const selection = tableHelper?.treeInstance?.selection as
    TableSelection | undefined;
  return selection ?? null;
}

function selectedRows(): Row[] {
  return Array.from(selected)
    .map((index) => rows[index])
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
  renderTable();
}

function clearPending(): void {
  for (const row of selectedRows()) {
    pending.delete(row.uri);
  }
  renderTable();
}

function allSelected(predicate: (row: Row) => boolean): boolean {
  const selectedNow = selectedRows();
  return selectedNow.length > 0 && selectedNow.every(predicate);
}

function updateToolbar(): void {
  const count = document.querySelector<HTMLElement>("#selection-count");
  if (count) {
    count.textContent =
      selected.size > 0
        ? t("document-items-dialog-selected", {
            args: { count: selected.size },
          })
        : "";
  }
  const importButton =
    document.querySelector<HTMLButtonElement>("#import-selected");
  if (importButton) {
    importButton.disabled = !allSelected(
      (row) => !row.ignored && row.reason === "cross-library",
    );
  }
  const ignoreButton =
    document.querySelector<HTMLButtonElement>("#ignore-selected");
  if (ignoreButton) {
    ignoreButton.disabled = !allSelected((row) => !row.ignored);
  }
  const unignoreButton =
    document.querySelector<HTMLButtonElement>("#unignore-selected");
  if (unignoreButton) {
    unignoreButton.disabled = !allSelected((row) => row.ignored);
  }
  const clearButton =
    document.querySelector<HTMLButtonElement>("#clear-pending");
  if (clearButton) {
    clearButton.disabled = !selectedRows().some((row) => pending.has(row.uri));
  }
  const selectAllButton =
    document.querySelector<HTMLButtonElement>("#select-all");
  if (selectAllButton) {
    selectAllButton.disabled = rows.length === 0;
    selectAllButton.textContent =
      rows.length > 0 && selected.size === rows.length
        ? t("document-items-dialog-select-none")
        : t("document-items-dialog-select-all");
  }
}

function renderTable(): void {
  tableHelper?.render(-1, () => undefined);
  updateToolbar();
}

function renderSummary(): void {
  const summary = document.querySelector<HTMLElement>("#summary");
  if (!summary) {
    return;
  }
  summary.textContent =
    rows.length === 0
      ? t("document-items-dialog-empty")
      : t("document-items-dialog-summary", {
          args: {
            total: rows.length,
            ignored: rows.filter((row) => row.ignored).length,
          },
        });
}

function getRowData(index: number): Record<string, string> {
  const row = rows[index];
  if (!row) {
    return { title: "", reason: "", location: "", status: "" };
  }
  const kind = pending.get(row.uri);
  return {
    title: row.cite.item.title || t("document-items-dialog-untitled"),
    reason: reasonLabel(row.reason),
    location: row.uri,
    status: kind ? pendingLabel(kind) : "—",
  };
}

function createTable(): VirtualizedTableHelper {
  const columns: ColumnOptions[] = [
    {
      dataKey: "title",
      label: t("document-items-dialog-col-title"),
      flex: 2,
      minWidth: 180,
    },
    {
      dataKey: "reason",
      label: t("document-items-dialog-col-reason"),
      width: 120,
    },
    {
      dataKey: "location",
      label: t("document-items-dialog-col-location"),
      flex: 2,
      minWidth: 160,
    },
    {
      dataKey: "status",
      label: t("document-items-dialog-col-status"),
      width: 120,
    },
  ];
  return new ztoolkit.VirtualizedTable(window)
    .setContainerId("items-table")
    .setProp({
      id: TABLE_ID,
      columns,
      showHeader: true,
      multiSelect: true,
      linesPerRow: 2,
      staticColumns: false,
      disableFontSizeScaling: true,
    })
    .setProp("getRowCount", () => rows.length)
    .setProp("getRowData", getRowData)
    .setProp("onSelectionChange", (selection) => {
      selected = new Set(selection.selected);
      updateToolbar();
    });
}

async function reload(includeIgnored: boolean): Promise<void> {
  if (!io) {
    return;
  }
  try {
    const result = await buildDocumentItemsRows(io.contexts, includeIgnored);
    rows = result.rows;
    selected = new Set();
    tableSelection()?.clearSelection();
    renderSummary();
    renderTable();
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
  applyZoteroUIProperties();
  io = readDocumentItemsIO();
  if (!io) {
    window.close();
    return;
  }

  tableHelper = createTable();

  const showIgnored = document.querySelector<HTMLInputElement>("#showIgnored");
  showIgnored?.addEventListener("change", () => {
    void reload(Boolean(showIgnored.checked));
  });

  document.querySelector("#select-all")?.addEventListener("click", () => {
    const selection = tableSelection();
    if (!selection) {
      return;
    }
    if (selected.size === rows.length) {
      selection.clearSelection();
    } else {
      selection.selectAll();
    }
  });
  document
    .querySelector("#import-selected")
    ?.addEventListener("click", () => setPending("import"));
  document
    .querySelector("#ignore-selected")
    ?.addEventListener("click", () => setPending("ignore"));
  document
    .querySelector("#unignore-selected")
    ?.addEventListener("click", () => setPending("unignore"));
  document
    .querySelector("#clear-pending")
    ?.addEventListener("click", clearPending);

  document.querySelector("#apply")?.addEventListener("click", applyActions);
  document.querySelector("#cancel")?.addEventListener("click", () => {
    rejectOrResolve(null);
    window.close();
  });

  window.addEventListener("unload", () => {
    rejectOrResolve(null);
  });

  renderSummary();
  await reload(false);
}

window.addEventListener("load", () => {
  void init();
});
