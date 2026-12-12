import { assert } from "chai";
import { createHash } from "node:crypto";
import {
  applyIntegrationManifest,
  parseIntegrationManifest,
  syncWordTemplate,
  syncWpsAddin,
  type IntegrationManifest,
  type IntegrationSyncIO,
} from "../src/modules/integrationSync";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

type FakeFile = { bytes: Uint8Array; sha256: string; size: number };

function file(value: string): FakeFile {
  const bytes = new TextEncoder().encode(value);
  return { bytes, sha256: sha256(value), size: bytes.length };
}

function digestOf(value: string): { sha256: string; size: number } {
  const { sha256: hash, size } = file(value);
  return { sha256: hash, size };
}

type FakeIo = IntegrationSyncIO & {
  files: Map<string, FakeFile>;
  dirs: string[];
  installWordCalls: number;
  installWpsCalls: number;
  failWordInstall: boolean;
  failWpsInstall: boolean;
};

function createFakeIo(options?: {
  files?: Record<string, string>;
  dirs?: string[];
  failWordInstall?: boolean;
  failWpsInstall?: boolean;
}): FakeIo {
  const files = new Map<string, FakeFile>();
  for (const [path, value] of Object.entries(options?.files ?? {})) {
    files.set(path, file(value));
  }
  const io: FakeIo = {
    files,
    dirs: options?.dirs ?? [],
    installWordCalls: 0,
    installWpsCalls: 0,
    failWordInstall: options?.failWordInstall ?? false,
    failWpsInstall: options?.failWpsInstall ?? false,
    getWordTemplatePath: async () => "word/Banyan.dotm",
    statSize: async (path) => files.get(path)?.size ?? null,
    readBytes: async (path) => {
      const entry = files.get(path);
      if (!entry) throw new Error(`missing ${path}`);
      return entry.bytes;
    },
    hashBytes: async (bytes) =>
      createHash("sha256").update(bytes).digest("hex"),
    listInstalledWpsDirs: async () => io.dirs,
    joinPath: (...segments) => segments.join("/"),
    installWord: async () => {
      io.installWordCalls += 1;
      return io.failWordInstall
        ? { success: false, message: "word install failed" }
        : { success: true };
    },
    installWps: async () => {
      io.installWpsCalls += 1;
      return io.failWpsInstall
        ? { success: false, message: "wps install failed" }
        : { success: true };
    },
  };
  return io;
}

function manifest(overrides?: {
  word?: string;
  wpsFiles?: Record<string, string>;
  wpsVersion?: string;
}): IntegrationManifest {
  const wpsFiles = overrides?.wpsFiles ?? { "ribbon.xml": "wps ribbon" };
  return {
    schemaVersion: 1,
    pluginVersion: "0.6.0-beta.3",
    word: {
      path: "Word/Banyan.dotm",
      ...digestOf(overrides?.word ?? "word template"),
    },
    wps: {
      name: "Banyan",
      version: overrides?.wpsVersion ?? "1.2.1",
      dir: `WPS/Banyan_${overrides?.wpsVersion ?? "1.2.1"}`,
      files: Object.fromEntries(
        Object.entries(wpsFiles).map(([path, value]) => [
          path,
          digestOf(value),
        ]),
      ),
    },
  };
}

describe("installed front-end sync", function () {
  describe("integration manifest", function () {
    it("accepts the build-generated shape", function () {
      const parsed = parseIntegrationManifest(manifest());
      assert.isNotNull(parsed);
      assert.equal(parsed!.wps.version, "1.2.1");
      assert.deepEqual(Object.keys(parsed!.wps.files), ["ribbon.xml"]);
    });

    it("rejects an unsupported schema or malformed digests", function () {
      assert.isNull(parseIntegrationManifest(null));
      assert.isNull(parseIntegrationManifest({ schemaVersion: 2 }));
      const broken = {
        ...manifest(),
        word: { path: "x", sha256: "nope", size: 1 },
      };
      assert.isNull(parseIntegrationManifest(broken));
    });
  });

  describe("syncWordTemplate", function () {
    it("leaves an absent template absent", async function () {
      const io = createFakeIo();
      assert.equal(await syncWordTemplate(manifest(), io), "skipped-absent");
      assert.equal(io.installWordCalls, 0);
    });

    it("keeps a current template", async function () {
      const io = createFakeIo({
        files: { "word/Banyan.dotm": "word template" },
      });
      assert.equal(await syncWordTemplate(manifest(), io), "current");
      assert.equal(io.installWordCalls, 0);
    });

    it("reinstalls a template whose bytes differ", async function () {
      const io = createFakeIo({
        files: { "word/Banyan.dotm": "old template" },
      });
      assert.equal(await syncWordTemplate(manifest(), io), "updated");
      assert.equal(io.installWordCalls, 1);
    });

    it("reports a failed reinstall", async function () {
      const io = createFakeIo({
        files: { "word/Banyan.dotm": "old template" },
        failWordInstall: true,
      });
      assert.equal(await syncWordTemplate(manifest(), io), "failed");
      assert.equal(io.installWordCalls, 1);
    });
  });

  describe("syncWpsAddin", function () {
    it("leaves an absent add-in absent", async function () {
      const io = createFakeIo();
      assert.equal(await syncWpsAddin(manifest(), io), "skipped-absent");
      assert.equal(io.installWpsCalls, 0);
    });

    it("keeps a matching add-in", async function () {
      const io = createFakeIo({
        dirs: ["jsaddons/Banyan_1.2.1"],
        files: { "jsaddons/Banyan_1.2.1/ribbon.xml": "wps ribbon" },
      });
      assert.equal(await syncWpsAddin(manifest(), io), "current");
      assert.equal(io.installWpsCalls, 0);
    });

    it("updates an add-in whose file content is stale", async function () {
      const io = createFakeIo({
        dirs: ["jsaddons/Banyan_1.2.1"],
        files: { "jsaddons/Banyan_1.2.1/ribbon.xml": "old ribbon" },
      });
      assert.equal(await syncWpsAddin(manifest(), io), "updated");
      assert.equal(io.installWpsCalls, 1);
    });

    it("updates an add-in that only has an older version directory", async function () {
      const io = createFakeIo({
        dirs: ["jsaddons/Banyan_1.2.0"],
        files: { "jsaddons/Banyan_1.2.0/ribbon.xml": "old ribbon" },
      });
      assert.equal(await syncWpsAddin(manifest(), io), "updated");
      assert.equal(io.installWpsCalls, 1);
    });

    it("keeps a same-content install even when the directory name lags", async function () {
      const io = createFakeIo({
        dirs: ["jsaddons/Banyan_1.2.0"],
        files: { "jsaddons/Banyan_1.2.0/ribbon.xml": "wps ribbon" },
      });
      assert.equal(await syncWpsAddin(manifest(), io), "current");
      assert.equal(io.installWpsCalls, 0);
    });

    it("reports a failed update", async function () {
      const io = createFakeIo({
        dirs: ["jsaddons/Banyan_1.2.0"],
        failWpsInstall: true,
      });
      assert.equal(await syncWpsAddin(manifest(), io), "failed");
    });
  });

  describe("applyIntegrationManifest", function () {
    it("does not let one front-end failure block the other", async function () {
      const io = createFakeIo({
        files: {
          "word/Banyan.dotm": "old template",
          "jsaddons/Banyan_1.2.1/ribbon.xml": "wps ribbon",
        },
        dirs: ["jsaddons/Banyan_1.2.1"],
        failWordInstall: true,
      });
      const summary = await applyIntegrationManifest(manifest(), io);
      assert.deepEqual(summary, { word: "failed", wps: "current" });
    });
  });
});
