import { assert } from "chai";
import { findOpenDocumentItemsDialog } from "../src/dialogs/documentItemsDialog";
import { addTrustedOrigin } from "../src/modules/server/trustedOrigins";
import { getPref, setPref } from "../src/utils/prefs";
import type { DocumentItemsRepairResponseData } from "../typings/server";

type RepairEndpoint = new () => {
  init(request: {
    headers: Record<string, string>;
    data: unknown;
  }): Promise<[number, string, string]>;
};

async function waitFor(condition: () => boolean, state: string) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out waiting for ${state}`);
}

async function repair(restore: string, missing: string, title: string) {
  const Endpoint = Zotero.Server.Endpoints[
    "/banyan/document-items/repair"
  ] as unknown as RepairEndpoint;
  const cites = [restore, missing].map((uri) => ({
    item: { itemType: "book", title, "z:uri": uri },
  }));
  const [status, , json] = await new Endpoint().init({
    headers: {
      origin: "https://writer.example",
      "x-banyan-client": "Independent writer",
      "zotero-allowed-request": "1",
    },
    data: {
      documentId: "test-repair",
      contexts: [{ id: "citation", page: 1, cites }],
      // A paired site cannot supply the dialog's answer.
      selected: [restore, missing],
      actions: [{ uri: missing, action: "import" }],
    },
  });
  return {
    status,
    data: JSON.parse(json).data as DocumentItemsRepairResponseData,
  };
}

describe("document item repair in Zotero", function () {
  it("requires Apply in the current window before restoring or creating items", async function () {
    this.timeout(90_000);
    const previous = getPref("serverTrustedOrigins");
    const missing = "http://zotero.org/users/987654321/items/ABCD2345";
    const title = "Repair test " + Zotero.Utilities.randomString(12);
    const original = new Zotero.Item("book");
    let copy: Zotero.Item | undefined;
    try {
      original.setField("title", title);
      await original.saveTx();
      original.deleted = true;
      await original.saveTx();
      const restore = Zotero.URI.getItemURI(original);
      addTrustedOrigin("https://writer.example", "Previously paired client");
      const count = () =>
        Zotero.DB.valueQueryAsync<number>("SELECT COUNT(*) FROM items");
      const before = Number(await count());

      for (const mode of ["cancel", "close", "keep", "apply"]) {
        const request = repair(restore, missing, title);
        await waitFor(() => {
          const doc = findOpenDocumentItemsDialog()?.document;
          return Boolean(
            doc?.querySelector("#items-tree .row") &&
            doc.querySelector("#apply:enabled"),
          );
        }, "the repair tree");
        const win = findOpenDocumentItemsDialog()!;
        const button = (id: string) =>
          win.document.querySelector<HTMLButtonElement>(`#${id}`)!;
        if (mode === "cancel") {
          assert.equal((await repair(restore, missing, title)).status, 409);
        }
        if (mode !== "keep") {
          win.document.querySelector<HTMLInputElement>("#select-all")!.click();
          await waitFor(() => !button("import-selected").disabled, "selection");
          button("import-selected").click();
          await waitFor(
            () =>
              Boolean(win.document.querySelector("#import-note")?.textContent),
            "pending import",
          );
        }
        assert.equal(await count(), before, "no save before Apply");
        assert.isTrue(original.deleted);
        if (mode === "close") win.close();
        else button(mode === "cancel" ? "cancel" : "apply").click();

        const { status, data } = await request;
        assert.equal(status, 200);
        await waitFor(() => !findOpenDocumentItemsDialog(), "window close");
        if (mode === "apply") {
          assert.isNotNull(data);
          const created = data!.imported.find((item) => !item.restored)!;
          const saved = Zotero.Items.get(created.itemId);
          if (!saved) assert.fail("The returned item must exist in Zotero");
          copy = saved;
          assert.equal(copy.getField("title"), title);
          assert.equal(created.oldUri, missing);
          assert.equal(created.newUri, Zotero.URI.getItemURI(copy));
          assert.equal(
            data!.imported.find((item) => item.restored)?.itemId,
            original.id,
          );
          assert.isFalse(original.deleted);
          assert.equal(await count(), before + 1);
          assert.lengthOf(data!.imported, 2);
          assert.isEmpty(data!.failed);
          assert.isEmpty(data!.documentOnly);
        } else {
          assert.equal(await count(), before);
          assert.isTrue(original.deleted);
          if (mode === "keep") {
            assert.sameMembers(data!.documentOnly, [missing, restore]);
            assert.isEmpty(data!.imported);
          } else assert.isNull(data);
        }
      }
    } finally {
      findOpenDocumentItemsDialog()?.close();
      setPref("serverTrustedOrigins", previous);
      if (copy?.id) await copy.eraseTx();
      if (original.id) await original.eraseTx();
    }
  });
});
