import { assert } from "chai";
import { posix } from "node:path";
import { StyleInstanceCache } from "../src/utils/styleInstanceCache";
import * as styleFiles from "../src/utils/styleFiles";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

const id = "owned-style";
const filename = `${id}.js`;
const target = `/data/banyan/${filename}`;

function setup() {
  const files = new Map([[id, { filename, title: "Old title" }]]);
  const disk = new Map([
    [target, "old"],
    ["/picked.js", "new"],
  ]);
  const { exports: api } = loadTypeScriptModule<{
    getStyle(
      style: { id: string },
      options: { recordLastUsed: boolean },
    ): Promise<unknown>;
    deleteStylesById(ids: string[]): Promise<boolean>;
    promptImportStyle(): Promise<boolean>;
    cached(): unknown;
  }>("src/modules/styles.ts", {
    globals: {
      addon: { data: { styles: { files, epoch: 0 } } },
      Zotero: { DataDirectory: { dir: "/data" } },
      PathUtils: { join: posix.join, filename: posix.basename },
      IOUtils: {
        makeDirectory() {},
        exists: (p: string) => disk.has(p),
        getChildren: () => [target],
        readUTF8: (p: string) => disk.get(p),
        writeUTF8: (p: string, code: string) => disk.set(p, code),
        remove: (p: string) => disk.delete(p),
      },
      Services: { prompt: { confirm: () => true } },
      ztoolkit: {
        FilePicker: class {
          open() {
            return "/picked.js";
          }
        },
      },
    },
    require: {
      "@banyan/core/validation/paramValues": {},
      "../utils/prefs": {},
      "./styleList": {},
      "../../addon/content/styleEditor/presets/presets-manifest.json": [],
      "../utils/locale": { useL10n: () => () => "" },
      "../utils/logger": {
        createLogger: () => ({
          error: (_: string, error: unknown) => {
            throw error;
          },
        }),
      },
      "./sandbox": {
        createStyle: (code: string) => ({ INFO: { id, title: code } }),
      },
      "../utils/styleFiles": styleFiles,
      "../utils/styleInstanceCache": { StyleInstanceCache },
    },
    // Reading at the original epoch distinguishes immediate eviction from lazy invalidation.
    appendSource: `exports.cached = () => styleInstances.get(${JSON.stringify(id)}, 0);`,
  });
  return { api, files, disk };
}

describe("style cache eviction through public commands", function () {
  it("evicts the compiled instance when deleting a style", async function () {
    const { api, files, disk } = setup();
    const instance = await api.getStyle({ id }, { recordLastUsed: false });
    assert.strictEqual(api.cached(), instance);
    assert.isTrue(await api.deleteStylesById([id]));
    assert.isUndefined(api.cached());
    assert.isFalse(files.has(id));
    assert.isFalse(disk.has(target));
  });

  it("evicts the compiled instance and index record when importing a replacement", async function () {
    const { api, files, disk } = setup();
    const instance = await api.getStyle({ id }, { recordLastUsed: false });
    assert.strictEqual(api.cached(), instance);
    assert.isTrue(await api.promptImportStyle());
    assert.isUndefined(api.cached());
    assert.isFalse(files.has(id));
    assert.equal(disk.get(target), "new");
  });
});
