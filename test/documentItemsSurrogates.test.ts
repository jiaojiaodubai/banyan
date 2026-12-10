import { assert } from "chai";
import { unloadSurrogateItems } from "../src/modules/documentItemsSurrogates";

/** Same synthetic identity range the document-items dialog page uses. */
const SURROGATE_ID_BASE = 2_000_000_000;

/**
 * Register a fabricated item exactly like the document-items dialog does: a
 * never-saved `document` item with an out-of-range id, an internal key and a
 * user-library reference, written into Zotero's global item cache.
 */
function registerSurrogate(offset: number): Zotero.Item {
  const item = new Zotero.Item("document");
  item.libraryID = Zotero.Libraries.userLibraryID;
  (item as unknown as { _id: number })._id = SURROGATE_ID_BASE + offset;
  (item as unknown as { _key: string })._key =
    Zotero.Utilities.randomString(8).toUpperCase();
  Zotero.Items.registerObject(item);
  return item;
}

describe("document items surrogate cleanup", function () {
  it("unloads every registered synthetic item", function () {
    const items = [registerSurrogate(11), registerSurrogate(12)];
    try {
      for (const item of items) {
        assert.equal(
          Zotero.Items.get(item.id),
          item,
          "the surrogate must be visible before cleanup",
        );
      }

      unloadSurrogateItems(items);

      for (const item of items) {
        assert.isFalse(
          Zotero.Items.get(item.id),
          "a closed dialog must not leave fabricated items in the cache",
        );
      }
    } finally {
      unloadSurrogateItems(items);
    }
  });

  it("accepts nothing to unload", function () {
    unloadSurrogateItems([]);
  });

  it("tolerates unloading the same items twice", function () {
    const item = registerSurrogate(13);
    try {
      unloadSurrogateItems([item]);
      unloadSurrogateItems([item]);
      assert.isFalse(Zotero.Items.get(item.id));
    } finally {
      unloadSurrogateItems([item]);
    }
  });
});
