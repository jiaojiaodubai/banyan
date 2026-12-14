import { assert } from "chai";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanGitEnv } from "../scripts/lib/hookPaths.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_GATES = [
  "npx tsc --noEmit",
  "pnpm lint:check",
  "pnpm test:node",
  "pnpm build",
  "pnpm test --no-watch",
];

async function loadPreCommitModule() {
  return import("../scripts/runPreCommit.mjs");
}

function isolatedEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...cleanGitEnv(process.env), ...extra };
}

function git(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = cleanGitEnv(),
) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env,
  }).trim();
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-precommit-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "Banyan Test"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  mkdirSync(path.join(dir, "node_modules"));
  writeFileSync(
    path.join(dir, ".env"),
    "ZOTERO_PLUGIN_ZOTERO_BIN_PATH=/fixture/zotero\n",
  );
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ packageManager: "pnpm@10.24.0" }),
  );
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, ["add", "a.txt", "package.json"]);
  return dir;
}

function makeStagedRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-precommit-clean-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "Banyan Test"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  mkdirSync(path.join(dir, "node_modules"));
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n.env\n");
  writeFileSync(
    path.join(dir, ".env"),
    "ZOTERO_PLUGIN_ZOTERO_BIN_PATH=/fixture/zotero\n",
  );
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ packageManager: "pnpm@10.24.0" }),
  );
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, ["add", ".gitignore", "package.json", "a.txt"]);
  git(dir, ["commit", "-m", "chore: init"]);
  writeFileSync(path.join(dir, "a.txt"), "b\n");
  git(dir, ["add", "a.txt"]);
  return { dir, tree: git(dir, ["write-tree"]) };
}

function verifiedMarkerPath(dir: string, tree: string) {
  return path.join(dir, ".git", "banyan", "markers", `${tree}.json`);
}

function wipTreeMarkerPath(dir: string, tree: string) {
  return path.join(dir, ".git", "banyan", "wip", "trees", `${tree}.json`);
}

function installPreCommitSimulation(repo: string, base: string) {
  const moduleUrl = pathToFileURL(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../scripts/runPreCommit.mjs",
    ),
  ).href;
  const helper = path.join(base, "precommit-hook.mjs");
  writeFileSync(
    helper,
    `import { main } from ${JSON.stringify(moduleUrl)};\n` +
      "const status = main([], {\n" +
      "  root: process.env.BANYAN_TEST_ROOT,\n" +
      "  env: process.env,\n" +
      "  checkPrerequisites: () => [],\n" +
      "  runGate: () => 0,\n" +
      "});\n" +
      "process.exit(status);\n",
  );
  const hooksDir = path.join(repo, ".git", "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const hook = path.join(hooksDir, "pre-commit");
  writeFileSync(hook, '#!/bin/sh\nexec node "$BANYAN_TEST_HOOK"\n');
  chmodSync(hook, 0o755);
  return helper;
}

describe("fail-closed pre-commit (D2)", function () {
  this.timeout(30000);

  it("accepts the current machine prerequisites", async function () {
    const { checkPrerequisites } = await loadPreCommitModule();
    assert.deepEqual(
      checkPrerequisites({
        root: ROOT,
        env: isolatedEnv({
          ZOTERO_PLUGIN_ZOTERO_BIN_PATH: "/fixture/zotero",
        }),
      }),
      [],
    );
  });

  it("fails closed without Zotero, node_modules or the required Node/pnpm", async function () {
    const { checkPrerequisites } = await loadPreCommitModule();
    const dir = mkdtempSync(path.join(tmpdir(), "banyan-precommit-empty-"));
    try {
      const errors = checkPrerequisites({
        root: dir,
        env: {},
        nodeVersion: "v20.0.0",
      }).join("\n");
      assert.include(errors, "Node >=24 required");
      assert.include(errors, "node_modules missing");
      assert.include(
        errors,
        "PRECOMMIT: Zotero binary not configured (set ZOTERO_PLUGIN_ZOTERO_BIN_PATH); fail-closed per R1/Q16",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes a WIP tree marker instead of running gates when BANYAN_WIP=1", async function () {
    const { main } = await loadPreCommitModule();
    const dir = makeRepo();
    try {
      const status = main([], {
        root: dir,
        env: isolatedEnv({
          BANYAN_WIP: "1",
          ZOTERO_PLUGIN_ZOTERO_BIN_PATH: "/fixture/zotero",
        }),
      });
      assert.equal(status, 0);
      const tree = git(dir, ["write-tree"]);
      assert.isTrue(existsSync(wipTreeMarkerPath(dir, tree)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects partially staged changes before running gates", async function () {
    const { main } = await loadPreCommitModule();
    const { dir, tree } = makeStagedRepo();
    try {
      writeFileSync(path.join(dir, "a.txt"), "unstaged\n");
      let gates = 0;
      const status = main([], {
        root: dir,
        env: isolatedEnv(),
        checkPrerequisites: () => [],
        runGate: () => {
          gates += 1;
          return 0;
        },
      });
      assert.equal(status, 1);
      assert.equal(gates, 0);
      assert.isFalse(existsSync(verifiedMarkerPath(dir, tree)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects untracked non-ignored files before running gates", async function () {
    const { main } = await loadPreCommitModule();
    const { dir, tree } = makeStagedRepo();
    try {
      writeFileSync(path.join(dir, "untracked.txt"), "pollution\n");
      let gates = 0;
      const status = main([], {
        root: dir,
        env: isolatedEnv(),
        checkPrerequisites: () => [],
        runGate: () => {
          gates += 1;
          return 0;
        },
      });
      assert.equal(status, 1);
      assert.equal(gates, 0);
      assert.isFalse(existsSync(verifiedMarkerPath(dir, tree)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects gate rewrites and gate-created untracked files", async function () {
    const { main } = await loadPreCommitModule();
    const { dir, tree } = makeStagedRepo();
    try {
      let mutated = false;
      const status = main([], {
        root: dir,
        env: isolatedEnv(),
        checkPrerequisites: () => [],
        runGate: () => {
          if (!mutated) {
            mutated = true;
            writeFileSync(path.join(dir, "a.txt"), "rewritten by gate\n");
            writeFileSync(path.join(dir, "gate-leftover.txt"), "artifact\n");
          }
          return 0;
        },
      });
      assert.equal(status, 1);
      assert.isFalse(existsSync(verifiedMarkerPath(dir, tree)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs the five default gates in order and records strict tree evidence", async function () {
    const { main } = await loadPreCommitModule();
    const { dir, tree } = makeStagedRepo();
    try {
      const calls: string[] = [];
      const status = main([], {
        root: dir,
        env: isolatedEnv(),
        checkPrerequisites: () => [],
        runGate: (command: string, args: string[]) => {
          calls.push([command, ...args].join(" "));
          return 0;
        },
      });
      assert.equal(status, 0);
      assert.deepEqual(calls, DEFAULT_GATES);
      const markerFile = verifiedMarkerPath(dir, tree);
      assert.isTrue(existsSync(markerFile));
      const marker = JSON.parse(readFileSync(markerFile, "utf8"));
      assert.equal(marker.version, 2);
      assert.equal(marker.kind, "verified");
      assert.equal(marker.result, "verified");
      assert.equal(marker.tree, tree);
      assert.equal(marker.stagedTree, tree);
      assert.equal(marker.measuredTree, tree);
      assert.isTrue(Number.isFinite(Date.parse(marker.time)));
      assert.deepEqual(marker.cmds, DEFAULT_GATES);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("clears stale verified evidence when a same-tree gate run fails", async function () {
    const { main } = await loadPreCommitModule();
    const { writeVerifiedMarker } = await import("../scripts/runPreCommit.mjs");
    const { dir, tree } = makeStagedRepo();
    try {
      writeVerifiedMarker({ root: dir, tree, commands: DEFAULT_GATES });
      assert.isTrue(existsSync(verifiedMarkerPath(dir, tree)));
      const status = main([], {
        root: dir,
        env: isolatedEnv(),
        checkPrerequisites: () => [],
        runGate: () => 17,
      });
      assert.equal(status, 1);
      assert.isFalse(existsSync(verifiedMarkerPath(dir, tree)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not carry an old verified marker into a same-tree WIP retry", async function () {
    const { main } = await loadPreCommitModule();
    const { auditCommit } = await import("../scripts/auditHooks.mjs");
    const { dir, tree } = makeStagedRepo();
    try {
      const verifiedStatus = main([], {
        root: dir,
        env: isolatedEnv(),
        checkPrerequisites: () => [],
        runGate: () => 0,
      });
      assert.equal(verifiedStatus, 0);
      assert.isTrue(existsSync(verifiedMarkerPath(dir, tree)));

      const wipStatus = main([], {
        root: dir,
        env: isolatedEnv({ BANYAN_WIP: "1" }),
        checkPrerequisites: () => [],
      });
      assert.equal(wipStatus, 0);
      assert.isFalse(existsSync(verifiedMarkerPath(dir, tree)));
      assert.isTrue(existsSync(wipTreeMarkerPath(dir, tree)));

      git(dir, ["commit", "--no-verify", "-m", "wip: same-tree retry"]);
      const sha = git(dir, ["rev-parse", "HEAD"]);
      assert.equal(auditCommit(dir).precommit, "wip");
      assert.isTrue(
        existsSync(
          path.join(dir, ".git", "banyan", "wip", "commits", `${sha}.json`),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects next-index and arbitrary GIT_INDEX_FILE values", async function () {
    const { main } = await loadPreCommitModule();
    const { dir, tree } = makeStagedRepo();
    try {
      for (const candidate of [
        path.join(dir, "alt-index"),
        path.join(dir, ".git", "next-index-12345.lock"),
      ]) {
        let gates = 0;
        const status = main([], {
          root: dir,
          env: isolatedEnv({ GIT_INDEX_FILE: candidate }),
          checkPrerequisites: () => [],
          runGate: () => {
            gates += 1;
            return 0;
          },
        });
        assert.equal(status, 1);
        assert.equal(gates, 0);
        assert.isFalse(existsSync(verifiedMarkerPath(dir, tree)));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("strips inherited Git repository env from gate processes", async function () {
    const { main } = await loadPreCommitModule();
    const { dir, tree } = makeStagedRepo();
    try {
      let seenEnv: NodeJS.ProcessEnv | undefined;
      const status = main([], {
        root: dir,
        env: isolatedEnv({
          GIT_DIR: path.join(dir, "inherited.git"),
          GIT_WORK_TREE: dir,
          GIT_INDEX_FILE: path.join(dir, ".git", "index"),
        }),
        checkPrerequisites: () => [],
        runGate: (
          _command: string,
          _args: string[],
          _root: string,
          env: NodeJS.ProcessEnv,
        ) => {
          seenEnv = env;
          return 0;
        },
      });
      assert.equal(status, 0);
      assert.isUndefined(seenEnv?.GIT_DIR);
      assert.isUndefined(seenEnv?.GIT_WORK_TREE);
      assert.isUndefined(seenEnv?.GIT_INDEX_FILE);
      assert.isTrue(existsSync(verifiedMarkerPath(dir, tree)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts index.lock during real git commit --all and -am", async function () {
    const { auditCommit } = await import("../scripts/auditHooks.mjs");
    const base = mkdtempSync(path.join(tmpdir(), "banyan-precommit-all-"));
    const repo = path.join(base, "repo");
    mkdirSync(repo);
    try {
      git(repo, ["init"]);
      git(repo, ["config", "user.name", "Banyan Test"]);
      git(repo, ["config", "user.email", "banyan@example.invalid"]);
      writeFileSync(path.join(repo, "a.txt"), "a\n");
      writeFileSync(path.join(repo, "b.txt"), "b\n");
      git(repo, ["add", "a.txt", "b.txt"]);
      git(repo, ["commit", "-m", "chore: init"]);
      const helper = installPreCommitSimulation(repo, base);
      const hookEnv = isolatedEnv({
        BANYAN_TEST_ROOT: repo,
        BANYAN_TEST_HOOK: helper,
      });

      writeFileSync(path.join(repo, "a.txt"), "a2\n");
      git(repo, ["commit", "--all", "-m", "test: commit all"], hookEnv);
      const firstTree = git(repo, ["rev-parse", "HEAD^{tree}"]);
      const firstMarker = verifiedMarkerPath(repo, firstTree);
      assert.isTrue(existsSync(firstMarker));
      assert.equal(
        JSON.parse(readFileSync(firstMarker, "utf8")).tree,
        firstTree,
      );
      assert.equal(auditCommit(repo).precommit, "verified");

      writeFileSync(path.join(repo, "b.txt"), "b2\n");
      git(repo, ["commit", "-am", "test: commit am"], hookEnv);
      const secondTree = git(repo, ["rev-parse", "HEAD^{tree}"]);
      assert.notEqual(secondTree, firstTree);
      const secondMarker = verifiedMarkerPath(repo, secondTree);
      assert.isTrue(existsSync(secondMarker));
      assert.equal(
        JSON.parse(readFileSync(secondMarker, "utf8")).tree,
        secondTree,
      );
      assert.equal(auditCommit(repo).precommit, "verified");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("fails closed and writes no marker when prerequisites are missing", async function () {
    const { main } = await loadPreCommitModule();
    const { dir, tree } = makeStagedRepo();
    try {
      let gates = 0;
      const status = main([], {
        root: dir,
        env: isolatedEnv(),
        checkPrerequisites: () => ["PRECOMMIT: missing prerequisite"],
        runGate: () => {
          gates += 1;
          return 0;
        },
      });
      assert.equal(status, 1);
      assert.equal(gates, 0);
      assert.isFalse(existsSync(verifiedMarkerPath(dir, tree)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
