import { createLogger } from "../utils/logger";

const log = createLogger("document-items-surrogates");

/**
 * Release the synthetic items a document-items dialog registered with the host.
 *
 * The repair dialog fabricates a `Zotero.Item` per inaccessible row so the
 * collection tree can render it, and registers it in Zotero's global item
 * cache under an out-of-range id. Zotero only drops a registered object on an
 * explicit `Items.unload()`/`reloadAll()`; without this the (fake) items stay
 * reachable from `Zotero.Items.get(id)` for the rest of the session, and every
 * dialog run adds another batch of keys to the cache.
 *
 * Safe to call with nothing to unload or twice: ids that are already unloaded
 * are simply deleted again.
 */
export function unloadSurrogateItems(items: Iterable<Zotero.Item>): void {
  const ids: number[] = [];
  for (const item of items) {
    const id = item?.id;
    if (typeof id === "number" && id > 0) {
      ids.push(id);
    }
  }
  if (!ids.length) {
    return;
  }
  try {
    Zotero.Items.unload(ids);
  } catch (error) {
    // Best-effort cleanup: rows are already gone from the dialog either way.
    log.error(`Failed to unload ${ids.length} synthetic item(s)`, error);
  }
}
