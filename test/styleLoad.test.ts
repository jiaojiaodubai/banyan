import { assert } from "chai";
import { loadStyles } from "../src/modules/styles";
import { config } from "../package.json";

const FIXTURE_ID = "banyan-test-duplicate-fixture";
const OLD_FILENAME = "zz-banyan-test-duplicate-old.js";
const NEW_FILENAME = "zz-banyan-test-duplicate-new.js";
const PRESET_FILENAME = "gb-t-7714-2025-numeric.js";

function styleDir(): string {
  return PathUtils.join(Zotero.DataDirectory.dir, "banyan");
}

function stylePath(filename: string): string {
  return PathUtils.join(styleDir(), filename);
}

/**
 * A valid style file derived from an installed preset, with its id and
 * `INFO.updated` replaced. Parsing the real preset keeps the fixture valid
 * without hand-maintaining a second style contract in the test.
 */
async function styleCode(id: string, updated: string): Promise<string> {
  const source = await IOUtils.readUTF8(stylePath(PRESET_FILENAME));
  return source
    .replace(/id: "gb-t-7714-2025-numeric"/, `id: "${id}"`)
    .replace(/updated: "[^"]*"/, `updated: "${updated}"`);
}

describe("style load duplicate resolution", function () {
  const globals = globalThis as Record<string, unknown>;
  let previousAddon: unknown;

  before(async function () {
    previousAddon = globals.addon;
    globals.addon = (Zotero as Record<string, unknown>)[config.addonInstance];
    // Presets are installed during startup; the fixture derives from one.
    if (!(await IOUtils.exists(stylePath(PRESET_FILENAME)))) {
      this.skip();
    }
  });

  after(async function () {
    globals.addon = previousAddon;
  });

  afterEach(async function () {
    // Leave the test profile's index and data directory as clean as possible.
    for (const filename of [OLD_FILENAME, NEW_FILENAME]) {
      await IOUtils.remove(stylePath(filename), { ignoreAbsent: true });
    }
    await loadStyles(true);
  });

  it("keeps the newer file when a new file declares an indexed id", async function () {
    await IOUtils.writeUTF8(
      stylePath(OLD_FILENAME),
      await styleCode(FIXTURE_ID, "2024-01-01T00:00:00Z"),
    );
    await loadStyles(true);
    assert.equal(
      addon.data.styles.files.get(FIXTURE_ID)?.filename,
      OLD_FILENAME,
      "the first file must be indexed",
    );

    // An incremental load (the import path) has to resolve a second file that
    // declares the same id against the metadata already in the index.
    await IOUtils.writeUTF8(
      stylePath(NEW_FILENAME),
      await styleCode(FIXTURE_ID, "2025-01-01T00:00:00Z"),
    );
    await loadStyles();

    assert.equal(
      addon.data.styles.files.get(FIXTURE_ID)?.filename,
      NEW_FILENAME,
      "the newer duplicate must replace the indexed file",
    );
    assert.isFalse(
      await IOUtils.exists(stylePath(OLD_FILENAME)),
      "the losing duplicate file must be deleted",
    );
    assert.isTrue(await IOUtils.exists(stylePath(NEW_FILENAME)));
  });

  it("keeps the indexed file when the duplicate is older", async function () {
    await IOUtils.writeUTF8(
      stylePath(OLD_FILENAME),
      await styleCode(FIXTURE_ID, "2025-01-01T00:00:00Z"),
    );
    await loadStyles(true);
    assert.equal(
      addon.data.styles.files.get(FIXTURE_ID)?.filename,
      OLD_FILENAME,
    );

    await IOUtils.writeUTF8(
      stylePath(NEW_FILENAME),
      await styleCode(FIXTURE_ID, "2024-01-01T00:00:00Z"),
    );
    await loadStyles();

    assert.equal(
      addon.data.styles.files.get(FIXTURE_ID)?.filename,
      OLD_FILENAME,
      "the old duplicate must not displace the newer indexed file",
    );
    assert.isFalse(await IOUtils.exists(stylePath(NEW_FILENAME)));
    assert.isTrue(await IOUtils.exists(stylePath(OLD_FILENAME)));
  });
});
