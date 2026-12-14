import { assert } from "chai";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

describe("dialog UI properties helper", function () {
  it("falls back to document.body and honors an explicit root", function () {
    const body = { kind: "dialog-body" };
    const explicitRoot = { kind: "explicit-root" };
    const registered: unknown[] = [];
    const { exports } = loadTypeScriptModule<{
      applyZoteroUIProperties(root?: Element): void;
    }>("src/utils/uiProperties.ts", {
      globals: {
        document: { body },
        Zotero: {
          UIProperties: {
            registerRoot(root: unknown) {
              registered.push(root);
            },
          },
        },
      },
    });

    exports.applyZoteroUIProperties();
    assert.deepEqual(registered, [body], "defaults to document.body");

    exports.applyZoteroUIProperties(explicitRoot as unknown as Element);
    assert.deepEqual(
      registered,
      [body, explicitRoot],
      "registers an explicit root as-is",
    );
  });
});
