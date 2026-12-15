import type { DocumentItemsRepairResponseData } from "../../typings/server";
import {
  applyDocumentItemsRepair,
  type InaccessibleItemInfo,
} from "../modules/inaccessibleItems";
import {
  activateSingletonDialog,
  findWindowByName,
  openDialogWindow,
  settleWhenDialogCloses,
  unwrapDialogIO,
} from "../utils/window";

export const DOCUMENT_ITEMS_DIALOG_NAME = "banyan-document-items-dialog";

export type DocumentItemsRepairIO = {
  rows: InaccessibleItemInfo[];
  deferred: {
    resolve: (selected: string[] | null) => void;
  };
};

/**
 * Keep the scan and the write in the opener. The dialog only chooses URIs
 * from this snapshot and releases its tree before any save can notify it.
 */
export async function openDocumentItemsRepairDialog(
  rows: InaccessibleItemInfo[],
): Promise<DocumentItemsRepairResponseData> {
  if (!addon.data.alive) return null;
  if (activateSingletonDialog(DOCUMENT_ITEMS_DIALOG_NAME)) {
    throw Object.assign(
      new Error("Another document-items dialog is already open"),

      { code: "http_409" },
    );
  }

  let resolveSelection!: (selected: string[] | null) => void;
  const promise = new Promise<string[] | null>((resolve) => {
    resolveSelection = resolve;
  });
  const io: DocumentItemsRepairIO = {
    rows,
    deferred: {
      // Copy into the opener's realm while the dialog window is still alive.
      resolve: (selected) =>
        resolveSelection(selected === null ? null : Array.from(selected)),
    },
  };

  const url = `chrome://${addon.data.config.addonRef}/content/documentItemsDialog.xhtml`;

  const win = openDialogWindow(
    url,
    "resizable",
    io,
    DOCUMENT_ITEMS_DIALOG_NAME,
  );

  // Belt-and-braces for the request: if the dialog page cannot settle (script
  // load failure, crash before its own unload hook runs), a real window close
  // must still resolve the opener instead of leaving the word processor
  // waiting forever. `Promise` resolution is idempotent, so the normal path
  // that already resolved from the page is unaffected.
  settleWhenDialogCloses(win, DOCUMENT_ITEMS_DIALOG_NAME, () => {
    io.deferred.resolve(null);
  });

  const selected = await promise;
  if (!addon.data.alive) return null;
  return applyDocumentItemsRepair(rows, selected);
}

export function readDocumentItemsIO(): DocumentItemsRepairIO | null {
  return unwrapDialogIO<DocumentItemsRepairIO>(window.arguments?.[0]);
}

export function findOpenDocumentItemsDialog(): Window | null {
  return findWindowByName(DOCUMENT_ITEMS_DIALOG_NAME);
}
