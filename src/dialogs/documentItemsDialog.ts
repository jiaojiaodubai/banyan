import type { CitationContext } from "@banyan/core/types/style";

import { normalizeCitationContexts } from "@banyan/core/validation/contexts";

import {
  collectContextDecisions,
  collectIgnoredUris,
} from "../modules/refreshDecisions";

import {
  scanInaccessibleItems,
  type InaccessibleItemInfo,
} from "../modules/inaccessibleItems";

import {
  activateSingletonDialog,
  findWindowByName,
  openDialogWindow,
  settleWhenDialogCloses,
  unwrapDialogIO,
} from "../utils/window";

import { createLogger } from "../utils/logger";

const log = createLogger("document-items-dialog");

export const DOCUMENT_ITEMS_DIALOG_NAME = "banyan-document-items-dialog";

export type DocumentItemsRepairAction =
  { kind: "import"; uris: string[] } | { kind: "document-only"; uri: string };

export type DocumentItemsRepairIO = {
  documentId: string;

  contexts: CitationContext[];

  deferred: {
    promise: Promise<DocumentItemsRepairAction[] | null>;

    resolve: (actions: DocumentItemsRepairAction[] | null) => void;
  };
};

/**

 * Open the plugin-owned document-items dialog and wait for the user's actions.

 *

 * The word processor waits for this promise (mode B): the dialog only collects

 * actions; the front-end applies them to field data after it closes. This keeps

 * field data the single durable source and avoids a cross-process pending queue.

 */

export async function openDocumentItemsRepairDialog(
  documentId: string,

  contexts: CitationContext[],
): Promise<DocumentItemsRepairAction[] | null> {
  if (activateSingletonDialog(DOCUMENT_ITEMS_DIALOG_NAME)) {
    throw Object.assign(
      new Error("Another document-items dialog is already open"),

      { code: "http_409" },
    );
  }

  let resolveActions!: (actions: DocumentItemsRepairAction[] | null) => void;

  const promise = new Promise<DocumentItemsRepairAction[] | null>((resolve) => {
    resolveActions = resolve;
  });

  const io: DocumentItemsRepairIO = {
    documentId,

    contexts,

    deferred: {
      promise,

      resolve: (actions) => resolveActions(actions),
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

  try {
    return await promise;
  } catch (error) {
    log.error("document-items dialog failed", error);

    return null;
  }
}

/** Scan contexts; resolved URIs are excluded so only decisions remain. */

export async function buildDocumentItemsRows(
  contexts: CitationContext[],
): Promise<InaccessibleItemInfo[]> {
  const resolved = collectIgnoredUris(collectContextDecisions(contexts));

  const normalized = normalizeCitationContexts(contexts);

  return scanInaccessibleItems(normalized, resolved);
}

export function readDocumentItemsIO(): DocumentItemsRepairIO | null {
  return unwrapDialogIO<DocumentItemsRepairIO>(window.arguments?.[0]);
}

export function findOpenDocumentItemsDialog(): Window | null {
  return findWindowByName(DOCUMENT_ITEMS_DIALOG_NAME);
}
