import { assert } from "chai";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadToolchainModule() {
  return import("../scripts/checkToolchainAssets.mjs");
}

function runGenerator(script: string) {
  return spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", script), "--check"],
    {
      cwd: ROOT,
      stdio: "ignore",
    },
  ).status;
}

describe("generated artifacts (C4)", function () {
  this.timeout(30000);

  it("accepts the committed i18n, style-editor and preset generators", function () {
    assert.equal(runGenerator("genFluentTypings.mjs"), 0);
    assert.equal(runGenerator("genStyleEditorDTS.mjs"), 0);
    assert.equal(runGenerator("genPresetsManifest.mjs"), 0);
  });

  function withGenerator(
    script: string,
    test: (
      root: string,
      check: () => import("node:child_process").SpawnSyncReturns<string>,
    ) => void,
  ) {
    const root = mkdtempSync(path.join(tmpdir(), "banyan-generated-"));
    function run() {
      return spawnSync(
        process.execPath,
        [path.join("scripts", script), "--check"],
        { cwd: root, encoding: "utf8" },
      );
    }
    try {
      mkdirSync(path.join(root, "scripts"));
      cpSync(
        path.join(ROOT, "scripts", script),
        path.join(root, "scripts", script),
      );
      test(root, run);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("detects added Fluent IDs without modifying tracked typings", function () {
    withGenerator("genFluentTypings.mjs", (root, check) => {
      for (const dir of ["addon/locale", "typings"])
        cpSync(path.join(ROOT, dir), path.join(root, dir), { recursive: true });
      assert.equal(check().status, 0);
      writeFileSync(
        path.join(root, "addon/locale/new.ftl"),
        "new-fixture-id = New",
      );
      const result = check();
      assert.equal(result.status, 1);
      assert.match(result.stderr, /is stale/);
    });
  });

  it("explains how to install missing editor dependencies", function () {
    withGenerator("genStyleEditorDTS.mjs", (_, check) => {
      const result = check();
      assert.equal(result.status, 1);
      assert.include(result.stderr, "pnpm install");
    });
  });

  it("requires the WPS generator check during integration verification", function () {
    const { scripts } = JSON.parse(
      readFileSync(path.join(ROOT, "package.json"), "utf8"),
    );
    const ci = readFileSync(
      path.join(ROOT, ".github/workflows/ci.yml"),
      "utf8",
    );
    assert.include(ci, "pnpm run check:generated:integration");
    assert.equal(
      scripts["check:generated:integration"],
      "node scripts/genWPSAddinManifest.mjs --check",
    );
  });

  it("rejects missing WPS assets and stale name or type", function () {
    withGenerator("genWPSAddinManifest.mjs", (root, check) => {
      const missing = check();
      assert.equal(missing.status, 1);
      assert.include(missing.stderr, "pnpm integrations:build");
      const dir = path.join(root, "addon/content/integration/WPS");
      mkdirSync(path.join(dir, "Demo_1"), { recursive: true });
      writeFileSync(path.join(dir, "Demo_1/index.html"), "demo");
      const manifest = {
        name: "Demo",
        version: "1",
        type: "wps",
        resourceRoot: "integration/WPS/Demo_1",
        files: ["index.html"],
      };
      for (const change of [{}, { name: "Other" }, { type: "other" }]) {
        writeFileSync(
          path.join(dir, "addin-manifest.json"),
          JSON.stringify({ ...manifest, ...change }, null, 2) + "\n",
        );
        assert.equal(check().status, Object.keys(change).length ? 1 : 0);
      }
    });
  });

  it("matches the toolchain addon asset hashes and reports mismatches or absent files", async function () {
    const { validateToolchainAssets } = await loadToolchainModule();
    assert.deepEqual(validateToolchainAssets(ROOT), []);
    const fixture = mkdtempSync(path.join(tmpdir(), "banyan-toolchain-"));
    try {
      mkdirSync(path.join(fixture, "addon/content/styleEditor"), {
        recursive: true,
      });
      writeFileSync(
        path.join(fixture, "toolchain.lock.json"),
        JSON.stringify({ addonAssets: { "lint.mjs": "deadbeef" } }),
      );
      writeFileSync(
        path.join(fixture, "addon/content/styleEditor/lint.mjs"),
        "content",
      );
      const mismatch = validateToolchainAssets(fixture);
      assert.match(
        mismatch.join("\n"),
        /hash .* != toolchain\.lock\.json deadbeef/,
      );
      rmSync(path.join(fixture, "addon/content/styleEditor/lint.mjs"));
      assert.match(
        validateToolchainAssets(fixture).join("\n"),
        /missing lint\.mjs/,
      );
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
