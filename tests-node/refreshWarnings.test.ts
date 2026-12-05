import { assert } from "chai";
import type { Cite } from "@banyan/core/types/style";
import {
  buildRefreshWarnings,
  type InaccessibleItemInfo,
} from "../src/modules/inaccessibleItems";

function itemInfo(
  reason: InaccessibleItemInfo["reason"],
  uri: string,
  contextId = "ctx-1",
): InaccessibleItemInfo {
  return {
    cite: { item: { id: "1" }, params: {} } as unknown as Cite,
    contextId,
    reason,
    uri,
  };
}

describe("refresh warnings", function () {
  it("maps every inaccessible reason to a non-fatal warning", function () {
    const warnings = buildRefreshWarnings([
      itemInfo("deleted", "http://zotero.org/users/1/items/AAAA"),
      itemInfo("cross-library", "http://zotero.org/users/2/items/BBBB"),
      itemInfo("unknown-group", "http://zotero.org/groups/3/items/CCCC"),
      itemInfo("invalid-uri", ""),
    ]);

    assert.lengthOf(warnings, 4);
    assert.deepEqual(
      warnings.map((warning) => warning.reason),
      ["deleted", "cross-library", "unknown-group", "invalid-uri"],
    );
    assert.deepEqual(
      warnings.map((warning) => warning.code),
      Array(4).fill("inaccessible-item"),
    );
  });

  it("keeps the context id and only attaches a URI when one exists", function () {
    const [withUri, withoutUri] = buildRefreshWarnings([
      itemInfo("deleted", "http://zotero.org/users/1/items/AAAA", "ctx-a"),
      itemInfo("invalid-uri", "", "ctx-b"),
    ]);

    assert.equal(withUri.contextId, "ctx-a");
    assert.equal(withUri.uri, "http://zotero.org/users/1/items/AAAA");
    assert.equal(withoutUri.contextId, "ctx-b");
    assert.notProperty(withoutUri, "uri");
  });

  it("is empty when every cited item is accessible", function () {
    assert.deepEqual(buildRefreshWarnings([]), []);
  });
});
