import { assert } from "chai";
import type { Cite } from "@banyan/core/types/style";
import {
  attachContextDecisions,
  collectContextDecisions,
  collectIgnoredUris,
  stripContextDecisions,
} from "../src/modules/refreshDecisions";
import {
  scanInaccessibleItems,
  selectCrossLibraryItems,
  type InaccessibleItemInfo,
} from "../src/modules/inaccessibleItems";

function info(
  reason: InaccessibleItemInfo["reason"],
  uri: string,
): InaccessibleItemInfo {
  return {
    cite: { item: { id: "1" }, params: {} } as unknown as Cite,
    contextId: "ctx-1",
    reason,
    uri,
  };
}

describe("refresh decisions", function () {
  it("collects per-context decisions from the raw request", function () {
    const decisions = collectContextDecisions([
      { id: "ctx-a", decisions: { "uri-a": "ignored" } },
      { id: "ctx-b", decisions: { "uri-b": "ignored", bad: 1 } },
      { id: "ctx-c" },
      { id: "", decisions: { "uri-c": "ignored" } },
      null,
    ]);

    assert.deepEqual(Array.from(decisions.keys()), ["ctx-a", "ctx-b"]);
    assert.deepEqual(decisions.get("ctx-a"), { "uri-a": "ignored" });
    assert.deepEqual(decisions.get("ctx-b"), { "uri-b": "ignored" });
  });

  it("flattens ignored URIs and strips the private field", function () {
    const decisions = collectContextDecisions([
      { id: "ctx-a", decisions: { "uri-a": "ignored" } },
      { id: "ctx-b", decisions: { "uri-b": "kept" } },
    ]);
    assert.deepEqual(Array.from(collectIgnoredUris(decisions)), ["uri-a"]);
    const contexts = [
      { id: "ctx-a", decisions: { "uri-a": "ignored" }, cites: [] },
      { id: "ctx-b", cites: [] },
    ];
    stripContextDecisions(contexts);
    assert.notProperty(contexts[0], "decisions");
    assert.deepEqual(contexts[1], { id: "ctx-b", cites: [] });
  });

  it("re-attaches decisions by citation id only when both sides exist", function () {
    const decisions = collectContextDecisions([
      { id: "ctx-a", decisions: { "uri-a": "ignored" } },
      { id: "ctx-b", decisions: { "uri-b": "ignored" } },
    ]);
    const sourceA: Record<string, unknown> = {};
    const citations = [
      { id: "ctx-a", source: sourceA },
      { id: "ctx-b" },
      { id: "ctx-c", source: {} },
    ];

    attachContextDecisions(citations, decisions);

    assert.deepEqual(sourceA.decisions, { "uri-a": "ignored" });
    assert.notProperty(citations[1], "source");
    assert.notProperty(citations[2].source as object, "decisions");
  });

  it("skips an explicitly ignored URI during the accessibility scan", async function () {
    const contexts = [
      {
        id: "ctx-ignored",
        page: 0,
        cites: [
          {
            item: {
              itemType: "book",
              "z:uri": "http://zotero.org/users/1/items/IGNORED",
            },
            params: {},
          },
        ],
        decisions: { "http://zotero.org/users/1/items/IGNORED": "ignored" },
      },
    ];

    // The decision check runs before any Zotero lookup, so this test needs no
    // global Zotero stub.
    const result = await scanInaccessibleItems(
      contexts as never,
      new Set(["http://zotero.org/users/1/items/IGNORED"]),
    );
    assert.deepEqual(result, []);
  });

  describe("document-items import selection", function () {
    it("treats undefined as all cross-library items", function () {
      const selected = selectCrossLibraryItems([
        info("cross-library", "uri-a"),
        info("cross-library", "uri-b"),
        info("deleted", "uri-c"),
      ]);
      assert.deepEqual(
        selected.map((item) => item.uri),
        ["uri-a", "uri-b"],
      );
    });

    it("treats an explicit empty list as none", function () {
      assert.deepEqual(
        selectCrossLibraryItems([info("cross-library", "uri-a")], []),
        [],
      );
    });

    it("filters by the requested URIs", function () {
      const selected = selectCrossLibraryItems(
        [info("cross-library", "uri-a"), info("cross-library", "uri-b")],
        ["uri-b"],
      );
      assert.deepEqual(
        selected.map((item) => item.uri),
        ["uri-b"],
      );
    });
  });
});
