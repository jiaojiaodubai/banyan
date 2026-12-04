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

let io = readDocumentItemsIO();
let rows: Row[] = [];
let settled = false;

function rejectOrResolve(actions: DocumentItemsRepairAction[] | null): void {
  if (settled) {
    return;
  }
  settled = true;
  io?.deferred.resolve(actions);
}

function actionForRow(row: Row): string {
  const select = document.querySelector<HTMLSelectElement>(
    `select[data-uri="${CSS.escape(row.uri)}"]`,
  );
  return select?.value ?? "none";
}

function reasonLabel(reason: InaccessibleItemInfo["reason"]): string {
  return t(`document-items-dialog-reason-${reason}`);
}

function render(): void {
  const list = document.querySelector<HTMLElement>("#items");
  const summary = document.querySelector<HTMLElement>("#summary");
  if (!list || !summary) {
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
  list.replaceChildren();
  for (const row of rows) {
    const rowElement = document.createElement("div");
    rowElement.className = "item";

    const title = document.createElement("div");
    title.className = "title";
    title.textContent =
      row.cite.item.title || t("document-items-dialog-untitled");
    rowElement.append(title);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${reasonLabel(row.reason)} · ${row.uri}`;
    rowElement.append(meta);

    const select = document.createElement("select");
    select.dataset.uri = row.uri;
    const option = (value: string, label: string) => {
      const element = document.createElement("option");
      element.value = value;
      element.textContent = label;
      select.append(element);
    };
    option("none", t("document-items-dialog-action-none"));
    if (!row.ignored && row.reason === "cross-library") {
      option("import", t("document-items-dialog-action-import"));
    }
    if (!row.ignored) {
      option("ignore", t("document-items-dialog-action-ignore"));
    } else {
      option("unignore", t("document-items-dialog-action-unignore"));
    }
    rowElement.append(select);
    list.append(rowElement);
  }
}

async function reload(includeIgnored: boolean): Promise<void> {
  if (!io) {
    return;
  }
  try {
    const result = await buildDocumentItemsRows(io.contexts, includeIgnored);
    rows = result.rows;
    render();
  } catch (error) {
    Zotero.logError(error as Error);
    const summary = document.querySelector<HTMLElement>("#summary");
    if (summary) {
      summary.textContent = t("document-items-dialog-load-failed");
    }
  }
}

async function init(): Promise<void> {
  applyZoteroUIProperties();
  io = readDocumentItemsIO();
  if (!io) {
    window.close();
    return;
  }

  const showIgnored = document.querySelector<HTMLInputElement>("#showIgnored");
  showIgnored?.addEventListener("change", () => {
    void reload(Boolean(showIgnored.checked));
  });

  document.querySelector("#apply")?.addEventListener("click", () => {
    const imports = new Set<string>();
    const actions: DocumentItemsRepairAction[] = [];
    for (const row of rows) {
      const action = actionForRow(row);
      if (action === "import") {
        imports.add(row.uri);
      } else if (action === "ignore") {
        actions.push({ kind: "ignore", uri: row.uri });
      } else if (action === "unignore") {
        actions.push({ kind: "unignore", uri: row.uri });
      }
    }
    if (imports.size > 0) {
      actions.push({ kind: "import", uris: Array.from(imports) });
    }
    rejectOrResolve(actions);
    window.close();
  });

  document.querySelector("#cancel")?.addEventListener("click", () => {
    rejectOrResolve(null);
    window.close();
  });

  window.addEventListener("unload", () => {
    rejectOrResolve(null);
  });

  await reload(false);
}

window.addEventListener("load", () => {
  void init();
});
