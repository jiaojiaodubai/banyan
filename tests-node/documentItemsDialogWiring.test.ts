import { assert } from "chai";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

describe("document items dialog wiring", function () {
  it("unloads the current dialog's surrogate rows before settling the opener", function () {
    const win = new EventTarget();
    const row = { id: 101 };
    const events: unknown[] = [];
    loadTypeScriptModule("src/dialogs/documentItemsDialogPage.ts", {
      globals: { window: win, row },
      require: {
        "../modules/documentItemsSurrogates": {
          unloadSurrogateItems: (items: Iterable<unknown>) =>
            events.push([...items]),
        },
        "../utils/uiProperties": {},
        "../utils/locale": { useL10n: () => () => "" },
        "./documentItemsDialog": {
          readDocumentItemsIO: () => ({
            deferred: { resolve: (actions: unknown) => events.push(actions) },
          }),
        },
      },
      // Seed the state an initialized table owns, then close it through the registered event.
      appendSource: "rowByItem.set(row, {}); selectedItems.add(row);",
    });
    win.dispatchEvent(new Event("unload"));
    win.dispatchEvent(new Event("unload"));
    assert.deepEqual(events, [[row], null]);
  });
});
