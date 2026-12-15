import { assert } from "chai";
import { createHash } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  installWordTemplate,
  installWPSAddin,
  uninstallWordTemplate,
  uninstallWPSAddin,
  getWordStartupDir,
  getWPSJsaddonsDir,
} from "../src/modules/integration";
import {
  parseIntegrationManifest,
  type IntegrationManifest,
} from "../src/modules/integrationFiles";
import { syncInstalledIntegrations } from "../src/modules/integrationSync";

function digestOf(value: string) {
  return {
    size: Buffer.byteLength(value),
    sha256: createHash("sha256").update(value).digest("hex"),
  };
}

function manifest(
  version = "1.2.1",
  template = "word",
  script = "wps",
): IntegrationManifest {
  return {
    schemaVersion: 1,
    pluginVersion: "0.6.0",
    word: { path: "Word/Banyan.dotm", ...digestOf(template) },
    wps: {
      name: "Banyan",
      version,
      dir: "WPS/Banyan_" + version,
      files: {
        "ribbon.xml": digestOf("ribbon"),
        "ui/main.js": digestOf(script),
      },
    },
  };
}

// Keep the real installation and digest logic. The stand-in stores just
// one registration as JSON. Actual XML handling is tested in Zotero.
function registrationDocument(text: string) {
  if (text.startsWith("<JsPlugin>")) {
    return {
      querySelector: () => ({
        textContent: text.match(/<Name>(.*?)<\/Name>/)?.[1],
      }),
    };
  }
  const attrs: Record<string, string> = text.startsWith("{")
    ? JSON.parse(text)
    : {};
  const node = {
    getAttribute: (key: string) => attrs[key] ?? null,
    setAttribute: (key: string, value: string) => {
      attrs[key] = value;
    },
    get parentNode() {
      return root;
    },
    remove: () => {
      delete attrs.name;
    },
  };
  const root = {
    nodeName: "jsplugins",
    querySelectorAll: () => (attrs.name ? [node] : []),
    appendChild: () => {},
  };
  return {
    attrs,
    documentElement: root,
    createElement: () => node,
    querySelector: () => null,
  };
}

describe("installed front-end sync", function () {
  let home: string;
  let word: string;
  let wps: string;
  let registration: string;
  let current: IntegrationManifest;
  let badStage: boolean;
  let failRegistration: boolean;
  const host = globalThis as Record<string, unknown>;
  const previous = new Map<string, unknown>();

  beforeEach(async function () {
    home = await mkdtemp(join(tmpdir(), "banyan-sync-"));
    current = manifest();
    badStage = false;
    failRegistration = false;
    const env = {
      addon: { data: { config: { addonRef: "banyan" } } },
      Services: { appinfo: { OS: "Darwin" }, env: { get: () => home } },
      PathUtils: { join, filename: basename, parent: dirname },
      IOUtils: {
        exists: existsSync,
        stat: async (path: string) => {
          const file = await stat(path);
          return {
            type: file.isDirectory() ? "directory" : "regular",
            size: file.size,
          };
        },
        computeHexDigest: async (path: string) =>
          createHash("sha256")
            .update(await readFile(path))
            .digest("hex"),
        makeDirectory: (path: string) => mkdir(path, { recursive: true }),
        createUniqueDirectory: (path: string, prefix: string) =>
          mkdtemp(join(path, prefix)),
        getChildren: async (path: string) =>
          (await readdir(path)).map((name) => join(path, name)),
        read: (path: string) => readFile(path),
        readUTF8: (path: string) => readFile(path, "utf8"),
        writeUTF8: async (
          path: string,
          xml: string,
          { tmpPath }: { tmpPath: string },
        ) => {
          await writeFile(tmpPath, xml);
          if (failRegistration) throw new Error("registration failed");
          await rename(tmpPath, path);
        },
        move: async (
          from: string,
          to: string,
          { noOverwrite }: { noOverwrite: boolean },
        ) => {
          assert.isTrue(noOverwrite);
          if (existsSync(to)) throw new Error("destination exists");
          await rename(from, to);
        },
        remove: rm,
      },
      Zotero: {
        File: {
          getContentsFromURLAsync: async () => JSON.stringify(current),
          pathToFile: (path: string) => ({
            isSymlink: () => lstatSync(path).isSymbolicLink(),
          }),
          download: async (url: string, path: string) => {
            const prefix = "chrome://banyan/content/integration/";
            assert.include(
              [
                prefix + current.word.path,
                ...Object.keys(current.wps.files).map(
                  (file) => prefix + current.wps.dir + "/" + file,
                ),
              ],
              url,
            );
            const content = url.endsWith(".dotm")
              ? "word"
              : url.endsWith(".xml")
                ? "ribbon"
                : "wps";
            await writeFile(path, badStage ? "truncated" : content);
          },
        },
      },
      Localization: class {
        formatMessagesSync() {
          return [{ value: "protected" }];
        }
      },
      DOMParser: class {
        parseFromString = registrationDocument;
      },
      XMLSerializer: class {
        serializeToString(doc: ReturnType<typeof registrationDocument>) {
          return JSON.stringify(doc.attrs);
        }
      },
    };
    for (const [key, value] of Object.entries(env)) {
      if (Object.hasOwn(host, key)) previous.set(key, host[key]);
      host[key] = value;
    }
    word = join(await getWordStartupDir(), "Banyan.dotm");
    wps = getWPSJsaddonsDir();
    registration = join(wps, "publish.xml");
  });

  afterEach(async function () {
    for (const key of [
      "addon",
      "Services",
      "PathUtils",
      "IOUtils",
      "Zotero",
      "DOMParser",
      "XMLSerializer",
      "Localization",
    ]) {
      if (previous.has(key)) host[key] = previous.get(key);
      else delete host[key];
    }
    previous.clear();
    await rm(home, { recursive: true, force: true });
  });

  async function existing(version = "1.2.0") {
    const dir = join(wps, "Banyan_" + version);
    await mkdir(join(dir, "ui"), { recursive: true });
    await mkdir(dirname(word), { recursive: true });
    await writeFile(word, "old template");
    await writeFile(join(dir, "ribbon.xml"), "ribbon");
    await writeFile(join(dir, "ui/main.js"), "old script");
    await writeFile(
      registration,
      JSON.stringify({
        name: "Banyan",
        type: "wps",
        url: basename(dir),
        version,
      }),
    );
    return dir;
  }

  it("rejects unsupported manifests, paths outside the bundle and bad digests", function () {
    assert.deepEqual(parseIntegrationManifest(current), current);
    assert.isNull(parseIntegrationManifest(null));
    assert.isNull(parseIntegrationManifest({ ...current, schemaVersion: 2 }));
    assert.isNull(
      parseIntegrationManifest({
        ...current,
        word: { ...current.word, sha256: "invalid" },
      }),
    );
    current.wps.files["../keep.txt"] = digestOf("keep");
    assert.isNull(parseIntegrationManifest(current));
  });

  it("leaves absent front ends absent and preserves unrelated prefix matches", async function () {
    const other = join(wps, "Banyan_backup");
    await mkdir(other, { recursive: true });
    const custom = join(wps, "Banyan_1.2.1-backup");
    await mkdir(custom);
    const customTemplate = join(dirname(word), "Other.dotm");
    await mkdir(dirname(word), { recursive: true });
    await writeFile(customTemplate, "custom");
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "skipped-absent",
      wps: "skipped-absent",
    });
    assert.isFalse(existsSync(word));
    assert.isFalse(existsSync(registration));
    assert.isTrue((await installWordTemplate()).success);
    assert.isTrue((await installWPSAddin()).success);
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "current",
      wps: "current",
    });
    assert.isTrue((await uninstallWPSAddin()).success);
    assert.isTrue((await uninstallWordTemplate()).success);
    assert.isTrue(existsSync(other));
    assert.isTrue(existsSync(custom));
    assert.equal(await readFile(customTemplate, "utf8"), "custom");
    assert.isFalse(existsSync(word));
    assert.isFalse(existsSync(join(wps, "Banyan_1.2.1")));
  });

  it("repairs a single unregistered legacy directory without a previous digest", async function () {
    const dir = await existing();
    await rm(registration);
    await mkdir(join(wps, "Banyan_fork"));
    assert.equal((await syncInstalledIntegrations())?.wps, "updated");
    assert.isFalse(existsSync(dir));
    assert.isTrue(existsSync(join(wps, "Banyan_fork")));
    assert.include(await readFile(registration, "utf8"), "Banyan_1.2.1");
  });

  it("updates both official copies, including a new version directory", async function () {
    const dir = await existing();
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "updated",
      wps: "updated",
    });
    assert.isFalse(existsSync(dir));
    assert.equal(await readFile(word, "utf8"), "word");
    assert.include(await readFile(registration, "utf8"), "Banyan_1.2.1");
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "current",
      wps: "current",
    });
  });

  it("replaces local edits and repairs missing and damaged files at the same version", async function () {
    const dir = await existing("1.2.1");
    await writeFile(word, "edit");
    await writeFile(join(dir, "extra.txt"), "custom");
    await writeFile(join(dir, "manifest.xml"), "broken");
    await rm(join(dir, "ribbon.xml"));
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "updated",
      wps: "updated",
    });
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "current",
      wps: "current",
    });
    assert.equal(await readFile(word, "utf8"), "word");
    assert.equal(await readFile(join(dir, "ribbon.xml"), "utf8"), "ribbon");
    assert.isFalse(existsSync(join(dir, "extra.txt")));
    await writeFile(word, "custom");
    await writeFile(join(dir, "ui/main.js"), "custom");
    assert.isTrue((await installWordTemplate()).success);
    assert.isTrue((await installWPSAddin()).success);
    assert.equal(await readFile(word, "utf8"), "word");
    assert.equal(await readFile(join(dir, "ui/main.js"), "utf8"), "wps");
  });

  it("restores a missing registered directory and respects a disabled registration", async function () {
    const dir = await existing();
    await rm(dir, { recursive: true });
    const entry = JSON.parse(await readFile(registration, "utf8"));
    await writeFile(
      registration,
      JSON.stringify({ ...entry, enable: "disable" }),
    );
    assert.equal((await syncInstalledIntegrations())?.wps, "updated");
    assert.equal(
      JSON.parse(await readFile(registration, "utf8")).enable,
      "disable",
    );
    assert.equal(
      await readFile(join(wps, "Banyan_1.2.1/ui/main.js"), "utf8"),
      "wps",
    );
  });

  it("keeps other identifiers and registrations that own a similar directory", async function () {
    const dir = await existing();
    const entry = JSON.parse(await readFile(registration, "utf8"));
    for (const other of [
      { ...entry, name: "MyPlugin" },
      { ...entry, type: "et" },
    ]) {
      await writeFile(registration, JSON.stringify(other));
      assert.equal((await syncInstalledIntegrations())?.wps, "skipped-absent");
      assert.equal(await readFile(registration, "utf8"), JSON.stringify(other));
      assert.isTrue(existsSync(dir));
    }
    await rm(registration);
    await writeFile(
      join(dir, "manifest.xml"),
      "<JsPlugin><Name>Other</Name></JsPlugin>",
    );
    assert.equal((await syncInstalledIntegrations())?.wps, "protected");
    assert.isFalse((await uninstallWPSAddin()).success);
    assert.isTrue(existsSync(dir));
  });

  it("does not use a noncanonical URL as an installation path", async function () {
    const dir = await existing();
    const modified = JSON.stringify({
      name: "Banyan",
      type: "wps",
      version: "1.2.0",
      url: "../other",
    });
    await writeFile(registration, modified);
    assert.equal((await syncInstalledIntegrations())?.wps, "protected");
    assert.isFalse((await uninstallWPSAddin()).success);
    assert.equal(await readFile(registration, "utf8"), modified);
    assert.isTrue(existsSync(dir));
  });

  it("rejects incomplete staged files without disturbing either old installation", async function () {
    const dir = await existing();
    badStage = true;
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "failed",
      wps: "failed",
    });
    assert.equal(await readFile(word, "utf8"), "old template");
    assert.equal(await readFile(join(dir, "ui/main.js"), "utf8"), "old script");
    assert.include(await readFile(registration, "utf8"), basename(dir));
  });

  it("rolls back a failed WPS registration independently of the Word update", async function () {
    const dir = await existing();
    const target = join(wps, "Banyan_1.2.1");
    await mkdir(target);
    await writeFile(join(target, "partial"), "old target");
    const xml = await readFile(registration, "utf8");
    failRegistration = true;
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "updated",
      wps: "failed",
    });
    assert.equal(await readFile(registration, "utf8"), xml);
    assert.equal(await readFile(join(dir, "ui/main.js"), "utf8"), "old script");
    assert.equal(await readFile(join(target, "partial"), "utf8"), "old target");
    assert.isFalse((await uninstallWPSAddin()).success);
    assert.isTrue(existsSync(dir));
    failRegistration = false;
    assert.deepEqual(await syncInstalledIntegrations(), {
      word: "current",
      wps: "updated",
    });
    assert.isFalse(existsSync(join(target, "partial")));
  });
});
