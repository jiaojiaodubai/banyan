import { assert } from "chai";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkHooks } from "../scripts/checkHooks.mjs";
import { installGitHook } from "../scripts/installGitHooks.mjs";
import { cleanGitEnv } from "../scripts/lib/hookPaths.mjs";
import { releaseTagForPush } from "../scripts/runReleasePush.mjs";
import { version } from "../package.json";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const zeros = "0".repeat(40);
let sha = "";
const HOOK_NAMES = [
  "pre-commit",
  "commit-msg",
  "pre-push",
  "post-commit",
  "post-rewrite",
];

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: cleanGitEnv(),
  }).trim();
}

function makeLinkedRepo() {
  const base = mkdtempSync(path.join(os.tmpdir(), "banyan-linked-hooks-"));
  const main = path.join(base, "main");
  mkdirSync(main);
  git(main, ["init"]);
  git(main, ["config", "user.name", "Banyan Test"]);
  git(main, ["config", "user.email", "banyan@example.invalid"]);
  cpSync(path.join(root, ".githooks"), path.join(main, ".githooks"), {
    recursive: true,
  });
  writeFileSync(path.join(main, "a.txt"), "a\n");
  git(main, ["add", ".githooks", "a.txt"]);
  git(main, ["commit", "-m", "chore: init"]);
  const linked = path.join(base, "linked");
  git(main, ["worktree", "add", "-b", "linked-fixture", linked]);
  return { base, main, linked };
}

function actualHookPath(checkout: string, name: string) {
  return path.resolve(
    checkout,
    git(checkout, ["rev-parse", "--git-path", `hooks/${name}`]),
  );
}

async function installAllHooks(checkout: string) {
  for (const name of HOOK_NAMES) {
    const installed = await installGitHook(
      actualHookPath(checkout, name),
      path.join(checkout, ".githooks", name),
    );
    assert.isTrue(installed, `failed to install ${name}`);
  }
}

describe("Git hooks", function () {
  before(function () {
    sha = git(root, ["rev-parse", "HEAD"]);
  });

  describe("pre-commit hook installation", function () {
    let directory: string;

    beforeEach(async function () {
      directory = await mkdtemp(path.join(os.tmpdir(), "banyan-hook-test-"));
    });

    afterEach(async function () {
      await rm(directory, { recursive: true, force: true });
    });

    it("installs the hook and is idempotent", async function () {
      const target = path.join(directory, "hooks", "pre-commit");
      const source = path.join(root, ".githooks", "pre-commit");
      assert.isTrue(await installGitHook(target, source));
      assert.isTrue(await installGitHook(target, source));
      const installed = await readFile(target, "utf8");
      assert.include(installed, "banyan-hook:pre-commit");
      assert.include(installed, "runPreCommit.mjs");
    });

    it("does not replace an existing hook", async function () {
      const target = path.join(directory, "pre-commit");
      await writeFile(target, "existing hook");
      assert.isFalse(
        await installGitHook(
          target,
          path.join(root, ".githooks", "pre-commit"),
        ),
      );
      assert.strictEqual(await readFile(target, "utf8"), "existing hook");
    });
  });

  describe("installed hook verification", function () {
    it("checks actual hook files in a linked worktree by content", async function () {
      const { base, linked } = makeLinkedRepo();
      try {
        assert.isTrue(statSync(path.join(linked, ".git")).isFile());
        await installAllHooks(linked);
        assert.deepEqual(checkHooks(linked).errors, []);
        const installed = actualHookPath(linked, "pre-commit");
        assert.isFalse(
          installed.startsWith(path.join(linked, ".git", "hooks")),
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    it("rejects a marker-only hook and preserves the custom file", async function () {
      const { base, linked } = makeLinkedRepo();
      try {
        await installAllHooks(linked);
        const target = actualHookPath(linked, "pre-commit");
        const custom = "#!/bin/sh\n# banyan-hook:pre-commit\nexit 0\n";
        writeFileSync(target, custom);
        const result = checkHooks(linked);
        const errors = result.errors.join("\n");
        assert.match(errors, /pre-commit/);
        assert.match(errors, /marker/);
        assert.match(errors, /chain unknown/);
        assert.match(
          result.statuses
            .map((entry: { status: string }) => entry.status)
            .join("\n"),
          /chain unknown/,
        );
        assert.strictEqual(readFileSync(target, "utf8"), custom);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    it("reports chain unknown for a custom core.hooksPath", async function () {
      const { base, main, linked } = makeLinkedRepo();
      try {
        await installAllHooks(linked);
        git(main, [
          "config",
          "core.hooksPath",
          path.join(base, "custom-hooks"),
        ]);
        const result = checkHooks(linked);
        assert.deepEqual(result.errors, []);
        assert.match(
          result.statuses
            .map((entry: { status: string }) => entry.status)
            .join("\n"),
          /chain unknown/,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  });

  describe("release push selection", function () {
    it("ignores ordinary branches and deleted tags", function () {
      const input = `refs/heads/main ${sha} refs/heads/main ${zeros}\n(delete) ${zeros} refs/tags/v1.0.0 ${sha}\n`;
      assert.isUndefined(releaseTagForPush(input, "1.0.0"));
    });

    it("selects a matching release tag", function () {
      assert.strictEqual(
        releaseTagForPush(
          `refs/tags/v1.0.0 ${sha} refs/tags/v1.0.0 ${zeros}\n`,
          "1.0.0",
        ),
        "v1.0.0",
      );
    });

    it("rejects an incorrect release tag and malformed input", function () {
      assert.throws(
        () =>
          releaseTagForPush(
            `refs/tags/v2.0.0 ${sha} refs/tags/v2.0.0 ${zeros}`,
            "1.0.0",
          ),
        /does not match/,
      );
      assert.throws(
        () => releaseTagForPush("incomplete", "1.0.0"),
        /Invalid pre-push/,
      );
    });

    it("runs the release gate for a matching tag and propagates its failure", async function () {
      const directory = await mkdtemp(
        path.join(os.tmpdir(), "banyan-push-test-"),
      );
      try {
        const windows = process.platform === "win32";
        const command = path.join(directory, windows ? "pnpm.cmd" : "pnpm");
        await writeFile(
          command,
          windows ? "@echo off\r\nexit /b 17\r\n" : "#!/bin/sh\nexit 17\n",
        );
        await chmod(command, 0o755);
        const tag = `v${version}`;
        const hookDirectory = path.join(directory, "hooks");
        await installGitHook(
          path.join(hookDirectory, "pre-push"),
          path.join(root, ".githooks", "pre-push"),
        );
        const inputPath = path.join(directory, "refs.txt");
        await writeFile(
          inputPath,
          `refs/tags/${tag} ${sha} refs/tags/${tag} ${zeros}\n`,
        );
        const result = spawnSync(
          "git",
          [
            "-c",
            `core.hooksPath=${hookDirectory}`,
            "hook",
            "run",
            `--to-stdin=${inputPath}`,
            "pre-push",
            "--",
            "origin",
            "https://example.invalid/repo.git",
          ],
          {
            cwd: root,
            env: cleanGitEnv({
              ...process.env,
              PATH: `${directory}${path.delimiter}${process.env.PATH || ""}`,
            }),
            encoding: "utf8",
          },
        );
        assert.strictEqual(result.status, 17, result.stderr);
        assert.include(
          result.stdout + result.stderr,
          `Testing release tag ${tag}`,
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  });
});
