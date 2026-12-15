import { assert } from "chai";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

describe("main window listener cleanup", function () {
  it("releases column and preference listeners on shutdown with windows open", function () {
    let columnReleases = 0;
    let preferenceReleases = 0;
    const noop = () => {};
    const { exports: hooks } = loadTypeScriptModule<{
      default: { onShutdown(): void };
    }>("src/hooks.ts", {
      globals: {
        addon: { data: { config: {} } },
        Zotero: {},
        ztoolkit: { unregisterAll: noop },
      },
      require: {
        "./modules/debug": {},
        "./modules/styleIndex": {},
        "./modules/preferences": {
          releasePreferences: () => ++preferenceReleases,
        },
        "./utils/ztoolkit": {},
        "./modules/styles": {},
        "./utils/locale": {},
        "./modules/mainWindow": {},
        "./modules/menu": {},
        "./modules/styleEditor": {},
        "./modules/multilingualItem": {},
        "./utils/startup": {},
        "./modules/extraValueColumn": {
          unregisterAllExtraValueColumnMenus: () => ++columnReleases,
        },
        "./modules/citedItemsSearch": { cleanupCitationColumn: noop },
        "./modules/multilingualRetype": { unregisterRetypeObserver: noop },
        "./modules/server": { shutdownServer: noop },
        "./modules/integrationSync": {},
        "./modules/itemFieldValidators": {
          closeItemFieldValidatorWindow: noop,
        },
        "./utils/window": { findWindowByName: noop },
        "./utils/logger": { createLogger: noop },
      },
    });
    hooks.default.onShutdown();
    assert.equal(columnReleases, 1);
    assert.equal(preferenceReleases, 1);
  });
});
