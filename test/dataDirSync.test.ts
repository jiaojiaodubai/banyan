import { assert } from "chai";
import { config, version as pluginVersion } from "../package.json";
import type { ensureStyleEditorRuntimeAssets } from "../src/modules/styleEditor";
import { getPref, setPref } from "../src/utils/prefs";

/**
 * The plugin's data-directory attachments (style-editor runtime assets) are
 * managed files: a plugin upgrade must bring them back to the bundled content,
 * otherwise the editor keeps using typings/scripts from an older release.
 *
 * The front-end (Word/WPS) attachment sync has the same contract but touches
 * files outside the data directory; its decision logic is covered by
 * tests-node/integrationSync.test.ts, the clean-profile offline WPS auth
 * contract by `pnpm verify:wps-auth`, and the installed offline page by the
 * release-machine WPS check (see docs/maintenance/RELEASE.md).
 */
describe("data dir attachment sync", function () {
  this.timeout(20000);

  let ensureAssets: typeof ensureStyleEditorRuntimeAssets;

  before(async function () {
    // Production modules read the global `addon` binding and the build-time
    // `__env__` define; the in-process test realm has neither, so install them
    // before the module is imported (a static import would run too early).
    const plugin = (Zotero as Record<string, unknown>)[config.addonInstance];
    assert.isOk(plugin, "plugin instance is available");
    (globalThis as Record<string, unknown>).addon = plugin;
    (globalThis as Record<string, unknown>).__env__ = "test";
    ({ ensureStyleEditorRuntimeAssets: ensureAssets } =
      await import("../src/modules/styleEditor"));
  });

  const managedAssetPath = () =>
    PathUtils.join(Zotero.DataDirectory.dir, "banyan", "item.d.ts");

  it("restores managed runtime assets after an upgrade", async function () {
    await ensureAssets();
    const original = await IOUtils.readUTF8(managedAssetPath());

    await IOUtils.writeUTF8(
      managedAssetPath(),
      "// stale runtime asset from an older release\n",
    );
    setPref("styleEditorAssetsVersion", "0.0.0");

    await ensureAssets();

    assert.equal(await IOUtils.readUTF8(managedAssetPath()), original);
    assert.equal(String(getPref("styleEditorAssetsVersion")), pluginVersion);
  });

  it("keeps current runtime assets untouched", async function () {
    await ensureAssets();
    const before = await IOUtils.readUTF8(managedAssetPath());

    await ensureAssets();

    assert.equal(await IOUtils.readUTF8(managedAssetPath()), before);
    assert.equal(String(getPref("styleEditorAssetsVersion")), pluginVersion);
  });
});
