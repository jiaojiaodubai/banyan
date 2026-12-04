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
  unwrapDialogIO,
} from "../utils/window";
import { createLogger } from "../utils/logger";

const log = createLogger("document-items-dialog");

export const DOCUMENT_ITEMS_DIALOG_NAME = "banyan-document-items-dialog";

export type DocumentItemsRepairAction =
  | { kind: "import"; uris: string[] }
  | { kind: "ignore"; uri: string }
  | { kind: "unignore"; uri: string };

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
  openDialogWindow(url, "resizable", io, DOCUMENT_ITEMS_DIALOG_NAME);
  try {
    return await promise;
  } catch (error) {
    log.error("document-items dialog failed", error);
    return null;
  }
}

/** Scan contexts and expose rows to the dialog page. */
export async function buildDocumentItemsRows(
  contexts: CitationContext[],
  includeIgnored: boolean,
): Promise<{
  rows: Array<InaccessibleItemInfo & { ignored: boolean }>;
  ignored: Set<string>;
}> {
  const ignored = collectIgnoredUris(collectContextDecisions(contexts));
  const normalized = normalizeCitationContexts(contexts);
  const items = await scanInaccessibleItems(normalized, new Set());
  const rows = items
    .filter((item) => includeIgnored || !ignored.has(item.uri))
    .map((item) => ({ ...item, ignored: ignored.has(item.uri) }));
  return { rows, ignored };
}

export function readDocumentItemsIO(): DocumentItemsRepairIO | null {
  return unwrapDialogIO<DocumentItemsRepairIO>(window.arguments?.[0]);
}

export function findOpenDocumentItemsDialog(): Window | null {
  return findWindowByName(DOCUMENT_ITEMS_DIALOG_NAME);
}
