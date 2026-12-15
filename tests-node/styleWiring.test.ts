import { assert } from "chai";
import { posix } from "node:path";
import { StyleInstanceCache } from "../src/utils/styleInstanceCache";
import { getStyleMigrationHints } from "../src/modules/styleMigration";
import * as styleFiles from "../src/utils/styleFiles";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

const id = "owned-style";
const filename = `${id}.js`;
const target = `/data/banyan/${filename}`;

function setup() {
  const notices: string[][] = [];
  const migrationNotices = new Map<string, string[]>();
  const errors: unknown[] = [];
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
    loadStyles(reset?: boolean): Promise<void>;
    cached(): unknown;
  }>("src/modules/styles.ts", {
    globals: {
      addon: { data: { styles: { files, epoch: 0, migrationNotices } } },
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
      "./styleList": { toStyleOptionParamInfos: () => [] },
      "./styleMigration": {
        getStyleMigrationHints,
        promptStyleMigration: (pending: ReadonlyMap<string, string[]>) => {
          if (pending.size) notices.push([...pending.keys()]);
        },
      },
      "../../addon/content/styleEditor/presets/presets-manifest.json": [],
      "../utils/locale": { useL10n: () => () => "" },
      "../utils/logger": {
        createLogger: () => ({
          error: (_: string, error: unknown) => errors.push(error),
          warn: () => {},
        }),
      },
      "./sandbox": {
        createStyle: (code: string) => {
          if (code.includes("throw ")) throw new Error("Style failed");
          return { INFO: { id, title: code } };
        },
      },
      "../utils/styleFiles": styleFiles,
      "../utils/styleInstanceCache": { StyleInstanceCache },
    },
    // Reading at the original epoch distinguishes immediate eviction from lazy invalidation.
    appendSource: `exports.cached = () => styleInstances.get(${JSON.stringify(id)}, 0);`,
  });
  return { api, files, disk, notices, errors };
}

describe("style file operations", function () {
  it("evicts the compiled instance when deleting a style", async function () {
    const { api, files, disk, errors } = setup();
    const instance = await api.getStyle({ id }, { recordLastUsed: false });
    assert.strictEqual(api.cached(), instance);
    assert.isTrue(await api.deleteStylesById([id]));
    assert.isUndefined(api.cached());
    assert.isFalse(files.has(id));
    assert.isFalse(disk.has(target));
    assert.isEmpty(errors);
  });

  it("evicts the compiled instance and index record when importing a replacement", async function () {
    const { api, files, disk, errors } = setup();
    const instance = await api.getStyle({ id }, { recordLastUsed: false });
    assert.strictEqual(api.cached(), instance);
    assert.isTrue(await api.promptImportStyle());
    assert.isUndefined(api.cached());
    assert.isFalse(files.has(id));
    assert.equal(disk.get(target), "new");
    assert.isEmpty(errors);
  });

  it("reports an imported style once, stays quiet on reads and forgets migrated files", async function () {
    const { api, disk, notices, errors } = setup();
    const legacy = "const UI = { cite: [] };";
    disk.set("/picked.js", legacy);
    assert.isTrue(await api.promptImportStyle());
    await api.loadStyles();
    assert.equal(disk.get(target), legacy);
    await api.getStyle({ id }, { recordLastUsed: false });
    await api.loadStyles();
    await api.loadStyles(true);
    assert.deepEqual(notices, [[filename]]);

    disk.set(target, "const CITE_PARAMS = [];");
    await api.loadStyles(true);
    assert.lengthOf(notices, 1);
    disk.set(target, legacy);
    await api.loadStyles(true);
    assert.deepEqual(notices, [[filename], [filename]]);
    assert.isEmpty(errors);
  });

  it("guides a failed import without overwriting the installed file", async function () {
    const { api, disk, notices, errors } = setup();
    disk.set("/picked.js", "const UI = {}; throw new Error();");
    assert.isFalse(await api.promptImportStyle());
    assert.deepEqual(notices, [["picked.js"]]);
    assert.equal(disk.get(target), "old");
    assert.lengthOf(errors, 1);
  });
});
