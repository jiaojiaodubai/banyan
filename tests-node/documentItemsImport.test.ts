import { assert } from "chai";
import {
  importInaccessibleItems,
  type InaccessibleItemInfo,
} from "../src/modules/inaccessibleItems";

type FakeItem = {
  itemType: string;
  fields: Record<string, string>;
  setField: (field: string, value: string) => void;
  setCreator: () => void;
  addTag: () => void;
  saveTx: () => Promise<number>;
  getField: (field: string) => string;
};

class FakeZoteroItem implements FakeItem {
  static created: FakeZoteroItem[] = [];
  static failSave = false;
  itemType: string;
  fields: Record<string, string> = {};
  saved = false;

  constructor(itemType: string) {
    this.itemType = itemType;
    FakeZoteroItem.created.push(this);
  }

  setField(field: string, value: string): void {
    this.fields[field] = value;
  }
  setCreator(): void {}
  addTag(): void {}
  getField(field: string): string {
    return this.fields[field] ?? "";
  }
  async saveTx(): Promise<number> {
    if (FakeZoteroItem.failSave) {
      throw new Error("save failed");
    }
    this.saved = true;
    return FakeZoteroItem.created.length;
  }
}

function cachedInfo(
  uri: string,
  item: Record<string, unknown>,
): InaccessibleItemInfo {
  return {
    cite: { item, params: {} } as unknown as InaccessibleItemInfo["cite"],
    contextId: "ctx",
    reason: "cross-library",
    uri,
  };
}

describe("importInaccessibleItems", function () {
  beforeEach(function () {
    FakeZoteroItem.created = [];
    FakeZoteroItem.failSave = false;
    (globalThis as Record<string, unknown>).Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: {
        getAll: async () => [] as FakeZoteroItem[],
      },
      Item: FakeZoteroItem,
    };
  });

  afterEach(function () {
    delete (globalThis as Record<string, unknown>).Zotero;
  });

  it("clones even when the library already has the same DOI", async function () {
    // Official Citation Explorer "Add to Library" clones; a book section and
    // its parent book can share an ISBN, so identifier reuse is unsafe.
    (globalThis as Record<string, unknown>).Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: {
        getAll: async () => [{ getField: () => "10.1000/ABC" }],
      },
      Item: FakeZoteroItem,
    };

    const result = await importInaccessibleItems([
      cachedInfo("old-uri", {
        itemType: "journalArticle",
        title: "Paper",
        DOI: "10.1000/abc",
      }),
    ]);

    assert.lengthOf(FakeZoteroItem.created, 1);
    assert.equal(
      result.imported.get("old-uri"),
      FakeZoteroItem.created[0] as unknown as Zotero.Item,
    );
    assert.deepEqual(result.failed, []);
  });

  it("restores a trashed item instead of cloning it", async function () {
    const trashed = {
      deleted: true,
      libraryID: 1,
      saveTx: async () => {
        trashed.deleted = false;
        return 1;
      },
    };
    (globalThis as Record<string, unknown>).Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: { get: (id: number) => (id === 42 ? trashed : false) },
      Item: FakeZoteroItem,
    };
    const info = cachedInfo("old-uri", {
      itemType: "book",
      title: "Trashed book",
    });
    info.canRestore = true;
    info.itemId = 42;
    const result = await importInaccessibleItems([info]);
    assert.lengthOf(FakeZoteroItem.created, 0);
    assert.isTrue(result.restored.has("old-uri"));
    assert.equal(
      result.imported.get("old-uri"),
      trashed as unknown as Zotero.Item,
    );
  });

  it("creates and saves a new item when no identifier matches", async function () {
    const result = await importInaccessibleItems([
      cachedInfo("old-uri", {
        itemType: "book",
        title: "A book",
        date: "2020",
        DOI: "10.1000/new",
      }),
    ]);

    assert.lengthOf(FakeZoteroItem.created, 1);
    assert.isTrue(FakeZoteroItem.created[0].saved);
    assert.equal(
      result.imported.get("old-uri"),
      FakeZoteroItem.created[0] as unknown as Zotero.Item,
    );
    assert.deepEqual(result.failed, []);
  });

  it("returns per-item failures instead of swallowing them", async function () {
    FakeZoteroItem.failSave = true;
    const result = await importInaccessibleItems([
      cachedInfo("old-uri", { itemType: "book", title: "Broken" }),
    ]);

    assert.equal(result.imported.size, 0);
    assert.deepEqual(
      result.failed.map((failure) => failure.uri),
      ["old-uri"],
    );
    assert.match(result.failed[0].message, /save failed/);
  });
});
