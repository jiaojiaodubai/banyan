import type { Cite, CitationContext } from "@banyan/core/types/style";

import type { RefreshWarning } from "../../typings/server";

import { getZoteroItemUri, ZOTERO_ITEM_URI_KEY } from "./sandbox/items";

import { useL10n } from "../utils/locale";

import { checkURIAccessibility, type InaccessibleReason } from "../utils/uri";

import { createLogger } from "../utils/logger";

const log = createLogger("inaccessible-items");

export type InaccessibleItemInfo = {
  cite: Cite;

  contextId: string;

  reason: InaccessibleReason;

  uri: string;

  /** True when the referenced item is in the library trash and can be restored. */

  canRestore?: boolean;

  /** Zotero item id for a restorable (trashed) item. */

  itemId?: number;
};

const t = useL10n();

/**

 * Whether a trashed item can be restored by "add to My Library".

 *

 * Only My Library owns a trash the user can restore from. A trashed item in an

 * accessible group library must be cloned instead, because restoring it would

 * put the citation back in the group rather than in My Library.

 */

export function isRestorableItem(itemId: number | undefined): boolean {
  if (!itemId) {
    return false;
  }
  const item = Zotero.Items.get(itemId);
  return Boolean(
    item && item.deleted && item.libraryID === Zotero.Libraries.userLibraryID,
  );
}

/**

 * Scan all contexts for inaccessible items

 *

 * Each distinct URI is checked and reported once: the same item is commonly

 * cited several times, while the dialog counts and the import step are per

 * item.

 *

 * @param contexts - Citation contexts to scan

 * @returns Array of inaccessible item information

 */

export async function scanInaccessibleItems(
  contexts: CitationContext[],

  ignoredUris: ReadonlySet<string> = new Set(),
): Promise<InaccessibleItemInfo[]> {
  const inaccessibleItems: InaccessibleItemInfo[] = [];

  const seenUris = new Set<string>();

  for (const context of contexts) {
    for (const cite of context.cites) {
      const uri = getZoteroItemUri(cite.item);

      if (!uri || seenUris.has(uri) || ignoredUris.has(uri)) {
        continue;
      }

      seenUris.add(uri);

      const accessibility = await checkURIAccessibility(uri);

      if (!accessibility.accessible && accessibility.reason) {
        inaccessibleItems.push({
          cite,

          contextId: context.id,

          reason: accessibility.reason,

          uri,

          canRestore: isRestorableItem(accessibility.itemId),

          itemId: accessibility.itemId,
        });
      }
    }
  }

  return inaccessibleItems;
}

/**

 * Convert inaccessible-item findings into non-blocking refresh warnings.

 *

 * `/banyan/refresh` must never wait for user input: it always returns a

 * complete `citations` + `bibliography` payload and annotates unresolved items

 * here, so the front-end can offer repair/import later. `scanInaccessibleItems`

 * already de-duplicates by URI, so this is one warning per distinct item.

 */

export function buildRefreshWarnings(
  items: InaccessibleItemInfo[],
): RefreshWarning[] {
  return items.map((info) => {
    return {
      code: "inaccessible-item",

      contextId: info.contextId,

      reason: info.reason,

      uri: info.uri,
    } satisfies RefreshWarning;
  });
}

/**

 * Group inaccessible items by reason

 */

export function groupInaccessibleItemsByReason(
  items: InaccessibleItemInfo[],
): Map<InaccessibleReason, InaccessibleItemInfo[]> {
  const grouped = new Map<InaccessibleReason, InaccessibleItemInfo[]>();

  for (const item of items) {
    const existing = grouped.get(item.reason) || [];

    existing.push(item);

    grouped.set(item.reason, existing);
  }

  return grouped;
}

/**

 * Show dialog to inform user about inaccessible items and provide solutions

 *

 * Only the reasons that were actually found are listed, and only the actions

 * that make sense for them are offered: importing is available solely when

 * there are cross-library items, because deleted and unknown-group items have

 * no metadata to import.

 *

 * @param inaccessibleItems - Array of inaccessible item information

 * @returns User's chosen action: 'import' | 'ignore' | 'cancel'

 */

export async function showInaccessibleItemsDialog(
  inaccessibleItems: InaccessibleItemInfo[],
): Promise<"import" | "ignore" | "cancel"> {
  const grouped = groupInaccessibleItemsByReason(inaccessibleItems);

  const counts = new Map<InaccessibleReason, number>([
    ["cross-library", grouped.get("cross-library")?.length || 0],

    ["deleted", grouped.get("deleted")?.length || 0],

    ["unknown-group", grouped.get("unknown-group")?.length || 0],

    ["invalid-uri", grouped.get("invalid-uri")?.length || 0],
  ]);

  const present = Array.from(counts)

    .filter(([, count]) => count > 0)

    .map(([reason]) => reason);

  const canImport = present.includes("cross-library");

  // Build message

  const lines: string[] = [t("inaccessible-items-intro")];

  for (const reason of present) {
    lines.push(
      `• ${t(`inaccessible-items-count-${reason}`, {
        args: { count: counts.get(reason) ?? 0 },
      })}`,
    );
  }

  lines.push("", t("inaccessible-items-reason-heading"));

  if (present.includes("cross-library")) {
    lines.push(`• ${t("inaccessible-items-reason-shared")}`);
  }

  if (present.includes("deleted")) {
    lines.push(`• ${t("inaccessible-items-reason-deleted")}`);
  }

  if (present.includes("unknown-group")) {
    lines.push(`• ${t("inaccessible-items-reason-group-access")}`);
  }

  if (present.includes("invalid-uri")) {
    lines.push(`• ${t("inaccessible-items-desc-invalid-uri")}`);
  }

  lines.push("", t("inaccessible-items-solution-heading"));

  if (canImport) {
    lines.push(
      `• ${t("inaccessible-items-solution-group")}`,

      `  (${t("inaccessible-items-solution-group-link")})`,

      `• ${t("inaccessible-items-solution-import")}`,
    );
  }

  if (present.includes("deleted")) {
    lines.push(`• ${t("inaccessible-items-solution-deleted")}`);
  }

  if (present.includes("unknown-group")) {
    lines.push(`• ${t("inaccessible-items-solution-unknown-group")}`);
  }

  lines.push(`• ${t("inaccessible-items-solution-ignore")}`);

  const actions: Array<{
    action: "import" | "ignore" | "cancel";

    label: string;
  }> = [];

  if (canImport) {
    actions.push({
      action: "import",

      label: t("inaccessible-items-button-import"),
    });
  }

  actions.push({
    action: "ignore",

    label: t("inaccessible-items-button-ignore"),
  });

  actions.push({
    action: "cancel",

    label: t("inaccessible-items-button-cancel"),
  });

  lines.push("", t("inaccessible-items-action-heading"));

  for (const { label } of actions) {
    lines.push(`- ${label}`);
  }

  const message = lines.join("\n");

  // Activate the Zotero main window so the modal becomes visible to the user.

  // Without this, the dialog can be hidden behind other applications (e.g. WPS),

  // causing the originating HTTP request to hang indefinitely waiting for user input.

  let parentWindow: Window | null = null;

  try {
    parentWindow = Zotero.getMainWindow() ?? null;

    if (parentWindow) {
      // @ts-expect-error activate is not typed

      Zotero.Utilities.Internal.activate(parentWindow);
    }
  } catch (e) {
    log.warn("Failed to activate the main window", e);
  }

  const [button0, button1, button2] = actions;

  const result = Zotero.Prompt.confirm({
    window: parentWindow,

    title: t("inaccessible-items-title"),

    text: message,

    button0: button0.label,

    button1: button1?.label,

    button2: button2?.label,
  });

  return actions[result]?.action ?? "cancel";
}

/**

 * Import inaccessible items to the current user's library

 *

 * This creates new items in the user's library based on the cached item data

 * from the citation context. The new items will have different URIs but the

 * same metadata.

 *

 * @param inaccessibleItems - Array of inaccessible item information

 * @returns Map of old URI to new item

 */

export type ImportInaccessibleFailure = {
  uri: string;

  message: string;
};

export type ImportInaccessibleResult = {
  restored: Set<string>;
  imported: Map<string, Zotero.Item>;

  failed: ImportInaccessibleFailure[];
};

/**

 * Select the cross-library items the caller asked to import.

 *

 * `uris === undefined` means "all cross-library items"; an explicit empty

 * array means "import nothing". The distinction matters for idempotent callers.

 */

export function selectRepairableItems(
  items: InaccessibleItemInfo[],
  uris?: string[],
): InaccessibleItemInfo[] {
  const wanted = Array.isArray(uris) ? new Set(uris) : null;
  return items.filter((info) => wanted === null || wanted.has(info.uri));
}

/**

 * Import inaccessible items to the current user's library.

 *

 * Only cross-library items carry usable cached metadata. Each item is saved in

 * its own transaction (`saveTx`) so one bad entry cannot roll back the rest;

 * failures are returned to the caller instead of only being logged.

 *

 * Identity: this intentionally does not auto-reuse by DOI/ISBN. The official

 * Citation Explorer "Add to Library" clones the item; identifier-based reuse

 * would conflate a bookSection with its parent book (shared ISBN).

 */

export async function importInaccessibleItems(
  inaccessibleItems: InaccessibleItemInfo[],
): Promise<ImportInaccessibleResult> {
  const imported = new Map<string, Zotero.Item>();

  const restored = new Set<string>();

  const failed: ImportInaccessibleFailure[] = [];

  // Every selected item is repairable: restore it when it is a trashed item in
  // My Library, otherwise clone it. The dialog does not split by reason, so
  // the list must not be filtered here either.

  const itemsToImport = inaccessibleItems;

  if (itemsToImport.length === 0) {
    log.info(
      `import: complete ${imported.size}/${restored.size}/${failed.length}`,
    );
    return { imported, restored, failed };
  }

  for (const info of itemsToImport) {
    try {
      if (info.canRestore && info.itemId) {
        const existing = Zotero.Items.get(info.itemId);
        if (
          existing &&
          existing.deleted &&
          existing.libraryID === Zotero.Libraries.userLibraryID
        ) {
          existing.deleted = false;
          await existing.saveTx();
          imported.set(info.uri, existing);
          restored.add(info.uri);
          continue;
        }
      }
      const cachedItem = info.cite.item;

      // Match Zotero's Citation Explorer "Add to Library" behavior: clone the

      // cached item and link it. Do not silently reuse an existing item by

      // DOI/ISBN --- a bookSection and its parent book share an ISBN, and a

      // hidden reuse would relink the citation to the wrong work.

      // Create new item in user's library

      const newItem = new Zotero.Item(cachedItem.itemType);

      // Set basic fields

      if (cachedItem.title) {
        newItem.setField("title", cachedItem.title);
      }

      if (cachedItem.date) {
        newItem.setField("date", cachedItem.date);
      }

      // Copy all other fields

      for (const [field, value] of Object.entries(cachedItem)) {
        if (
          typeof value === "string" &&
          field !== "id" &&
          field !== "itemType" &&
          field !== "title" &&
          field !== "date" &&
          field !== ZOTERO_ITEM_URI_KEY
        ) {
          try {
            newItem.setField(field, value);
          } catch {
            // Skip invalid fields
          }
        }
      }

      // Copy creators. Cached Banyan creators carry a single `name`, while

      // Zotero.Item.setCreator wants firstName/lastName; a bare `name` makes

      // save() fail for some item types.

      if (Array.isArray(cachedItem.creators)) {
        for (let i = 0; i < cachedItem.creators.length; i++) {
          const cachedCreator = cachedItem.creators[i];

          if (!cachedCreator || typeof cachedCreator !== "object") {
            continue;
          }

          const creator: Record<string, unknown> = {
            ...(cachedCreator as Record<string, unknown>),
          };

          if (typeof creator.name === "string" && creator.name.length > 0) {
            creator.lastName = creator.name;

            creator.firstName = "";

            delete creator.name;
          }

          try {
            newItem.setCreator(
              i,

              // TODO: Remove this assertion after zotero-types syncs newer

              // Zotero creator types such as "originalCreator".

              creator as unknown as Parameters<Zotero.Item["setCreator"]>[1],
            );
          } catch (e) {
            log.warn("Skipped an incompatible creator while importing", e);
          }
        }
      }

      // Copy tags

      if (Array.isArray(cachedItem.tags)) {
        for (const tag of cachedItem.tags) {
          newItem.addTag(tag);
        }
      }
      await newItem.saveTx();

      imported.set(info.uri, newItem);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);

      failed.push({ uri: info.uri, message });

      log.error("Failed to import items", e);
    }
  }

  log.info(
    `import: complete ${imported.size}/${restored.size}/${failed.length}`,
  );
  return { imported, restored, failed };
}
