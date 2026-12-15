import { assert } from "chai";
import {
  applyDocumentItemsRepair,
  type InaccessibleItemInfo,
} from "../src/modules/inaccessibleItems";

function row(uri: string, title = uri): InaccessibleItemInfo {
  return {
    uri,
    reason: "cross-library",
    contextId: "ctx",
    cite: {
      item: { id: "1", itemType: "book", title, creators: [] },
      params: {},
    },
  };
}

describe("document item repair", function () {
  const saves: string[] = [];
  let failRestore: boolean;
  const trashed = {
    id: 42,
    key: "ORIGINAL",
    libraryID: 1,
    deleted: true,
    async saveTx() {
      if (failRestore) return false;
      saves.push(this.key);
      return true;
    },
  };
  let restore: InaccessibleItemInfo;
  const host = globalThis as Record<string, unknown>;

  beforeEach(function () {
    restore = {
      ...row("old"),
      reason: "deleted",
      canRestore: true,
      itemId: trashed.id,
    };
    failRestore = false;
    trashed.deleted = true;
    saves.length = 0;
    host.Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: { get: (id: number) => (id === trashed.id ? trashed : false) },
      URI: { getItemURI: (item: { key: string }) => "uri/" + item.key },
      Item: class {
        id = 43;
        key = "NEW";
        libraryID = 1;
        title = "";
        setField(field: string, value: string) {
          if (field === "title") this.title = value;
        }
        async saveTx() {
          if (this.title === "broken") throw new Error("save failed");
          saves.push(this.title);
          return this.id;
        }
      },
    };
  });

  afterEach(function () {
    delete host.Zotero;
  });

  it("distinguishes cancellation from keeping all items in the document", async function () {
    const rows = [row("book"), restore];
    assert.isNull(await applyDocumentItemsRepair(rows, null));
    assert.deepEqual(await applyDocumentItemsRepair(rows, []), {
      imported: [],
      failed: [],
      documentOnly: ["book", "old"],
    });
    assert.deepEqual(saves, []);
    assert.isTrue(trashed.deleted);
  });

  it("applies only approved rows once and returns committed identities", async function () {
    const result = await applyDocumentItemsRepair(
      [row("book"), row("book", "duplicate"), row("keep"), restore],
      ["book", "unseen", "book", "old"],
    );
    assert.deepEqual(saves, ["book", "ORIGINAL"]);
    assert.isFalse(trashed.deleted);
    assert.deepEqual(result, {
      imported: [
        {
          oldUri: "book",
          newUri: "uri/NEW",
          itemId: 43,
          key: "NEW",
          libraryID: 1,
          restored: false,
        },
        {
          oldUri: "old",
          newUri: "uri/ORIGINAL",
          itemId: 42,
          key: "ORIGINAL",
          libraryID: 1,
          restored: true,
        },
      ],
      failed: [],
      documentOnly: ["keep"],
    });
  });

  it("keeps the item trashed when saving the restore fails", async function () {
    failRestore = true;
    const result = await applyDocumentItemsRepair([restore], ["old"]);
    assert.isNotNull(result);
    assert.isTrue(trashed.deleted);
    assert.deepEqual(result.imported, []);
    assert.deepEqual(
      result.failed.map((item) => item.uri),
      ["old"],
    );
    assert.deepEqual(result.documentOnly, []);
  });

  it("reports a stale restore and a failed save without cloning or suppressing retries", async function () {
    trashed.deleted = false;
    const result = await applyDocumentItemsRepair(
      [restore, row("broken"), row("good")],
      ["old", "broken", "good"],
    );
    assert.isNotNull(result);
    assert.deepEqual(saves, ["good"]);
    assert.deepEqual(
      result.imported.map((item) => item.oldUri),
      ["good"],
    );
    assert.sameMembers(
      result.failed.map((item) => item.uri),
      ["old", "broken"],
    );
    assert.deepEqual(result.documentOnly, []);
  });
});
