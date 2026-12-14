import { assert } from "chai";
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const VERIFIER_URL = pathToFileURL(
  fileURLToPath(new URL("../scripts/verifyCommitRange.mjs", import.meta.url)),
).href;

const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

async function loadVerifyModule() {
  return import("../scripts/verifyCommitRange.mjs");
}

function git(cwd: string, args: string[]) {
  return execFileSync(
    "git",
    ["-c", "protocol.file.allow=always", "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: GIT_ENV,
    },
  );
}

function initRepo(dir: string) {
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Banyan Test"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  git(dir, ["config", "core.hooksPath", path.join(dir, ".git", ".no-hooks")]);
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-verify-range-"));
  initRepo(dir);
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "0.0.0" }),
  );
  writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "chore: init"]);
  const base = git(dir, ["rev-parse", "HEAD"]).trim();
  writeFileSync(path.join(dir, "a.txt"), "b\n");
  git(dir, ["commit", "-q", "-am", "feat: second"]);
  const broken = git(dir, ["rev-parse", "HEAD"]).trim();
  writeFileSync(path.join(dir, "a.txt"), "c\n");
  git(dir, ["commit", "-q", "-am", "fix: third"]);
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  return { dir, base, broken, head };
}

function makeSubmoduleRepo() {
  const container = mkdtempSync(
    path.join(tmpdir(), "banyan-verify-range-sub-"),
  );
  const sub = path.join(container, "sub");
  const dir = path.join(container, "main");
  mkdirSync(sub);
  mkdirSync(dir);

  initRepo(sub);
  writeFileSync(path.join(sub, "s.txt"), "one\n");
  git(sub, ["add", "-A"]);
  git(sub, ["commit", "-q", "-m", "chore: sub one"]);
  const s1 = git(sub, ["rev-parse", "HEAD"]).trim();
  writeFileSync(path.join(sub, "s.txt"), "two\n");
  git(sub, ["commit", "-q", "-am", "chore: sub two"]);
  const s2 = git(sub, ["rev-parse", "HEAD"]).trim();

  initRepo(dir);
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "0.0.0" }),
  );
  writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "chore: base"]);
  const base = git(dir, ["rev-parse", "HEAD"]).trim();

  git(dir, ["submodule", "add", "-q", sub, "integrations/Banyan-for-WPS"]);
  const subCheckedOut = path.join(dir, "integrations/Banyan-for-WPS");
  git(subCheckedOut, ["checkout", "-q", "--detach", s1]);
  git(dir, ["add", ".gitmodules", "integrations/Banyan-for-WPS"]);
  git(dir, ["commit", "-q", "-m", "feat: pin submodule one"]);
  const rev1 = git(dir, ["rev-parse", "HEAD"]).trim();

  git(subCheckedOut, ["checkout", "-q", "--detach", s2]);
  git(dir, ["add", "integrations/Banyan-for-WPS"]);
  git(dir, ["commit", "-q", "-m", "feat: pin submodule two"]);
  const rev2 = git(dir, ["rev-parse", "HEAD"]).trim();

  return { container, dir, sub, base, rev1, rev2, s1, s2 };
}

type RunnerContext = {
  cwd: string;
  env: Record<string, string | undefined>;
  rev: string;
};

type RunnerCall = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  rev: string;
};

function writeIntegrationManifest(cwd: string, payload: unknown) {
  const dir = path.join(cwd, "addon/content/integration");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "integration-manifest.json"),
    `${JSON.stringify(payload)}\n`,
  );
}

const FULL_ENV = {
  BANYAN_VERIFY_FULL_ACCEPT: "1",
  ZOTERO_PLUGIN_ZOTERO_BIN_PATH: "/zotero",
  ZOTERO_PLUGIN_PROFILE_PATH: "/should/not/be/used",
  PATH: process.env.PATH,
  TZ: "UTC",
  CI: "0",
  SECRET_SHOULD_NOT_PASS: "nope",
};

const R1_COMMANDS = [
  "npx tsc --noEmit",
  "pnpm lint:check",
  "pnpm test:node",
  "pnpm build",
  "pnpm test --no-watch",
];

describe("verify:commit-range (F1/S6)", function () {
  this.timeout(30000);

  it("fails on the middle commit even when a later commit fixes it", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken, head } = makeRepo();
    try {
      const result = verifyCommitRange({
        root: dir,
        base,
        head,
        worktree: path.join(dir, ".work"),
        runner: (
          _command: string,
          args: string[],
          context: { rev: string },
        ) => ({
          status: context.rev === broken && args[0] === "tsc" ? 1 : 0,
        }),
      });
      assert.equal(result.code, 1, JSON.stringify(result.errors));
      assert.lengthOf(result.receipt.results, 1);
      assert.equal(result.receipt.results[0].rev, broken);
      assert.equal(result.receipt.results[0].actualRev, broken);
      assert.isFalse(result.receipt.results[0].ok);
      assert.equal(
        result.receipt.results[0].steps.at(-1).command,
        "npx tsc --noEmit",
      );
      assert.deepEqual(result.receipt.expectedCommits, [broken, head]);
      assert.equal(result.receipt.base, base);
      assert.equal(result.receipt.head, head);
      assert.match(result.receipt.results[0].dependencyHash, /^[0-9a-f]{64}$/);
      assert.equal(result.receipt.results[0].assets.source, "missing");
      assert.isTrue(existsSync(result.receipt.receipt));
      assert.isFalse(existsSync(path.join(dir, ".work")));
      assert.isTrue(
        result.receipt.cleanup.every((entry: { ok: boolean }) => entry.ok),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes a clean range and records the receipt", async function () {
    const { verifyCommitRange, integrationAssetHash } =
      await loadVerifyModule();
    const { dir, base, broken, head } = makeRepo();
    try {
      const calls: RunnerCall[] = [];
      const result = verifyCommitRange({
        root: dir,
        base,
        head,
        worktree: path.join(dir, ".work"),
        runner: (command: string, args: string[], context: RunnerContext) => {
          calls.push({
            command,
            args: [...args],
            cwd: context.cwd,
            env: context.env,
            rev: context.rev,
          });
          return { status: 0 };
        },
      });
      assert.equal(result.code, 0, JSON.stringify(result.errors));
      assert.lengthOf(result.receipt.results, 2);
      const installCall = calls.find((call) => call.args[0] === "install");
      assert.equal(installCall?.env.CI, "1");
      assert.isTrue(
        calls
          .filter((call) => call.args[0] !== "install")
          .every((call) => call.env.CI === undefined),
      );
      assert.deepEqual(result.receipt.expectedCommits, [broken, head]);
      for (const entry of result.receipt.results) {
        assert.equal(entry.actualRev, entry.rev);
        assert.isTrue(entry.ok);
        assert.match(entry.dependencyHash, /^[0-9a-f]{64}$/);
        assert.equal(entry.assets.source, "missing");
        assert.isFalse(entry.assets.verified);
        assert.isNull(entry.assets.sha256);
      }
      const receipt = JSON.parse(readFileSync(result.receipt.receipt, "utf8"));
      assert.equal(receipt.code, 0);
      assert.equal(receipt.mode, "fast");
      assert.isTrue(receipt.preflight);
      assert.match(receipt.assetPolicy, /fast-preflight/);
      assert.isNull(integrationAssetHash(dir));
      assert.isFalse(existsSync(path.join(dir, ".work")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks tracked-file drift after gates with positive and negative runners", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, head } = makeRepo();
    try {
      const clean = verifyCommitRange({
        root: dir,
        base,
        head,
        worktree: path.join(dir, ".work-clean"),
        runner: (_command: string, _args: string[], context: RunnerContext) => {
          writeFileSync(
            path.join(context.cwd, "generated.tmp"),
            "untracked output\n",
          );
          return { status: 0 };
        },
      });
      assert.equal(clean.code, 0, JSON.stringify(clean.errors));
      assert.isTrue(
        clean.receipt.results.every(
          (entry: { trackedChanges: string }) => entry.trackedChanges === "",
        ),
      );

      const drifted = verifyCommitRange({
        root: dir,
        base,
        head,
        worktree: path.join(dir, ".work-drifted"),
        runner: (command: string, args: string[], context: RunnerContext) => {
          if (
            context.rev === head &&
            command === "pnpm" &&
            args[0] === "test:node"
          ) {
            writeFileSync(path.join(context.cwd, "a.txt"), "rewritten\n");
          }
          return { status: 0 };
        },
      });
      assert.equal(drifted.code, 1);
      assert.lengthOf(drifted.receipt.results, 2);
      const last = drifted.receipt.results.at(-1);
      assert.isFalse(last.ok);
      assert.equal(last.step, "tracked");
      assert.include(last.trackedChanges, "a.txt");
      assert.match(drifted.errors.join("\n"), /VERIFY-RANGE-DRIFT/);
      assert.isFalse(existsSync(path.join(dir, ".work-drifted")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 3 on a commit or time budget instead of passing", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken, head } = makeRepo();
    try {
      const capped = verifyCommitRange({
        root: dir,
        base,
        head,
        maxCommits: 1,
        worktree: path.join(dir, ".work"),
        runner: () => ({ status: 0 }),
      });
      assert.equal(capped.code, 3);
      assert.match(capped.receipt.reason, /VERIFY-RANGE-BUDGET/);
      assert.lengthOf(capped.receipt.expectedCommits, 2);
      assert.lengthOf(capped.receipt.results, 0);
      let clock = 0;
      const timed = verifyCommitRange({
        root: dir,
        base,
        head,
        budgetMinutes: 1,
        worktree: path.join(dir, ".work-timed"),
        now: () => (clock += 120_000),
        runner: () => ({ status: 0 }),
      });
      assert.equal(timed.code, 3);
      assert.match(timed.receipt.reason, /budget-minutes/);
      const times = [0, 0, 3_600_000];
      let tick = 0;
      const finalBudget = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        budgetMinutes: 1,
        worktree: path.join(dir, ".work-final-budget"),
        now: () => times[Math.min(tick++, times.length - 1)],
        runner: () => ({ status: 0 }),
      });
      assert.equal(finalBudget.code, 3);
      assert.match(finalBudget.receipt.reason, /budget-minutes/);
      assert.lengthOf(finalBudget.receipt.results, 1);
      assert.isTrue(finalBudget.receipt.results[0].ok);
      assert.isFalse(existsSync(path.join(dir, ".work")));
      assert.isFalse(existsSync(path.join(dir, ".work-timed")));
      assert.isFalse(existsSync(path.join(dir, ".work-final-budget")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed in full mode without acceptance or exported Zotero", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, head } = makeRepo();
    try {
      const noAccept = verifyCommitRange({
        root: dir,
        base,
        head,
        full: true,
        env: {},
      });
      assert.equal(noAccept.code, 3);
      assert.match(noAccept.errors.join("\n"), /VERIFY-RANGE-FULL-ACCEPT/);

      const noZotero = verifyCommitRange({
        root: dir,
        base,
        head,
        full: true,
        env: { BANYAN_VERIFY_FULL_ACCEPT: "1", PATH: process.env.PATH },
      });
      assert.equal(noZotero.code, 3);
      assert.match(noZotero.errors.join("\n"), /VERIFY-RANGE-ZOTERO/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs full mode per commit: integration build, verify, pins, then R1", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, head } = makeRepo();
    try {
      mkdirSync(path.join(dir, "addon/content/integration"), {
        recursive: true,
      });
      writeFileSync(
        path.join(dir, "addon/content/integration/ROOT_ONLY.txt"),
        "root asset that must not be copied\n",
      );
      const calls: RunnerCall[] = [];
      const sawRootAsset: boolean[] = [];
      const result = verifyCommitRange({
        root: dir,
        base,
        head,
        full: true,
        worktree: path.join(dir, ".work"),
        env: FULL_ENV,
        runner: (command: string, args: string[], context: RunnerContext) => {
          calls.push({
            command,
            args: [...args],
            cwd: context.cwd,
            env: context.env,
            rev: context.rev,
          });
          sawRootAsset.push(
            existsSync(
              path.join(context.cwd, "addon/content/integration/ROOT_ONLY.txt"),
            ),
          );
          if (command === "pnpm" && args[0] === "integrations:build") {
            writeIntegrationManifest(context.cwd, { rev: context.rev });
          }
          return { status: 0 };
        },
      });
      assert.equal(result.code, 0, JSON.stringify(result.errors));
      assert.equal(result.receipt.mode, "full");
      assert.isFalse(result.receipt.preflight);
      assert.equal(result.receipt.assetPolicy, "per-commit-gitlink-build");
      assert.lengthOf(result.receipt.results, 2);
      assert.isTrue(sawRootAsset.every((seen) => !seen));

      const [first, second] = result.receipt.results;
      for (const entry of [first, second]) {
        assert.deepEqual(
          entry.steps
            .map((step: { command: string }) => step.command)
            .filter((command: string) => R1_COMMANDS.includes(command)),
          R1_COMMANDS,
        );
        assert.isFalse(
          entry.steps.some(
            (step: { command: string }) =>
              step.command.startsWith("git submodule update") ||
              step.command.startsWith("git submodule foreach"),
          ),
        );
      }
      assert.include(
        first.steps.map((step: { command: string }) => step.command),
        "pnpm integrations:build",
      );
      assert.include(
        first.steps.map((step: { command: string }) => step.command),
        "pnpm verify:integrations",
      );
      assert.include(
        first.steps.map((step: { command: string }) => step.command),
        "git submodule pins",
      );
      assert.include(
        second.steps.map((step: { command: string }) => step.command),
        "pnpm integrations:build",
      );
      assert.isTrue(
        first.steps.every((step: { status: number }) => step.status === 0),
      );
      assert.isTrue(
        second.steps.every((step: { status: number }) => step.status === 0),
      );
      for (const entry of [first, second]) {
        assert.equal(entry.assets.source, "built-from-commit-gitlinks");
        assert.isTrue(entry.assets.verified);
        assert.match(entry.assets.sha256, /^[0-9a-f]{64}$/);
        assert.lengthOf(entry.pins, 0);
      }
      assert.notEqual(first.assets.sha256, second.assets.sha256);
      assert.equal(
        result.receipt.profile,
        path.join(result.receipt.worktree, ".scaffold", "test", "profile"),
      );
      assert.deepEqual(result.receipt.runtime, {
        profile: path.join(
          result.receipt.worktree,
          ".scaffold",
          "test",
          "profile",
        ),
        data: path.join(result.receipt.worktree, ".scaffold", "test", "data"),
        plugin: path.join(
          result.receipt.worktree,
          ".scaffold",
          "test",
          "resource",
        ),
      });
      assert.match(
        result.receipt.profileEnv,
        new RegExp(
          `${path.join(".scaffold", "verify-range", "profile").replace(/\\/g, "\\\\")}`,
        ),
      );
      assert.notEqual(result.receipt.profileEnv, result.receipt.profile);
      for (const call of calls) {
        assert.equal(
          call.env.ZOTERO_PLUGIN_PROFILE_PATH,
          result.receipt.profileEnv,
        );
        assert.isUndefined(call.env.SECRET_SHOULD_NOT_PASS);
        assert.isUndefined(call.env.BANYAN_VERIFY_FULL_ACCEPT);
        assert.equal(call.env.TZ, "UTC");
      }
      const installCall = calls.find((call) => call.args[0] === "install");
      assert.equal(installCall?.env.CI, "1");
      assert.isTrue(
        calls
          .filter((call) => call.args[0] !== "install")
          .every((call) => call.env.CI === undefined),
      );
      assert.isFalse(existsSync(path.join(dir, ".work")));
      assert.isFalse(existsSync(result.receipt.profile));
      assert.isFalse(existsSync(result.receipt.profileEnv));
      assert.isTrue(
        result.receipt.cleanup.every((entry: { ok: boolean }) => entry.ok),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("labels fast-mode assets and never claims full verification", async function () {
    const { verifyCommitRange, integrationAssetHash } =
      await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      mkdirSync(path.join(dir, "addon/content/integration"), {
        recursive: true,
      });
      writeFileSync(
        path.join(dir, "addon/content/integration/root-asset.json"),
        '{"from":"main"}\n',
      );
      const calls: RunnerCall[] = [];
      const seenInWorktree: boolean[] = [];
      const result = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        worktree: path.join(dir, ".work"),
        runner: (command: string, args: string[], context: RunnerContext) => {
          calls.push({
            command,
            args: [...args],
            cwd: context.cwd,
            env: context.env,
            rev: context.rev,
          });
          seenInWorktree.push(
            existsSync(
              path.join(
                context.cwd,
                "addon/content/integration/root-asset.json",
              ),
            ),
          );
          return { status: 0 };
        },
      });
      assert.equal(result.code, 0, JSON.stringify(result.errors));
      assert.equal(result.receipt.mode, "fast");
      assert.isTrue(result.receipt.preflight);
      assert.match(result.receipt.assetPolicy, /fast-preflight/);
      const entry = result.receipt.results[0];
      assert.equal(entry.assets.source, "main-worktree");
      assert.isFalse(entry.assets.verified);
      assert.equal(entry.assets.sha256, integrationAssetHash(dir));
      assert.isTrue(seenInWorktree.some(Boolean));
      assert.isFalse(
        calls.some(
          (call) =>
            call.args[0] === "integrations:build" ||
            call.args[0] === "verify:integrations" ||
            call.args[0] === "lint:check",
        ),
      );
      assert.isTrue(calls.some((call) => call.args[0] === "lint:main"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails an empty range instead of passing", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, head } = makeRepo();
    try {
      const result = verifyCommitRange({
        root: dir,
        base: head,
        head,
        runner: () => ({ status: 0 }),
      });
      assert.equal(result.code, 2);
      assert.match(result.errors.join("\n"), /VERIFY-RANGE-EMPTY/);
      assert.deepEqual(result.receipt.expectedCommits, []);
      assert.lengthOf(result.receipt.results, 0);
      assert.isNull(result.receipt.worktree);
      assert.isTrue(existsSync(result.receipt.receipt));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never overwrites receipts and records expected set, actual SHAs and digests", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken, head } = makeRepo();
    try {
      const receiptDir = path.join(dir, ".scaffold/receipts");
      mkdirSync(receiptDir, { recursive: true });
      const sentinel = path.join(
        receiptDir,
        `commit-range-${base.slice(0, 7)}-${head.slice(0, 7)}.json`,
      );
      writeFileSync(sentinel, "sentinel-receipt\n");
      const first = verifyCommitRange({
        root: dir,
        base,
        head,
        worktree: path.join(dir, ".work-1"),
        runner: () => ({ status: 0 }),
      });
      const second = verifyCommitRange({
        root: dir,
        base,
        head,
        worktree: path.join(dir, ".work-2"),
        runner: () => ({ status: 0 }),
      });
      assert.equal(first.code, 0, JSON.stringify(first.errors));
      assert.equal(second.code, 0, JSON.stringify(second.errors));
      assert.equal(readFileSync(sentinel, "utf8"), "sentinel-receipt\n");
      assert.notEqual(first.receipt.receipt, sentinel);
      assert.notEqual(second.receipt.receipt, sentinel);
      assert.notEqual(first.receipt.receipt, second.receipt.receipt);
      assert.isTrue(existsSync(first.receipt.receipt));
      assert.isTrue(existsSync(second.receipt.receipt));
      const receipt = JSON.parse(readFileSync(first.receipt.receipt, "utf8"));
      assert.equal(receipt.base, base);
      assert.equal(receipt.head, head);
      assert.deepEqual(receipt.expectedCommits, [broken, head]);
      assert.lengthOf(receipt.results, 2);
      for (const entry of receipt.results) {
        assert.equal(entry.actualRev, entry.rev);
        assert.match(entry.dependencyHash, /^[0-9a-f]{64}$/);
        assert.isArray(entry.steps);
        assert.isAbove(entry.steps.length, 0);
      }
      assert.lengthOf(
        readdirSync(receiptDir).filter((name) => name.endsWith(".json")),
        3,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses pre-existing explicit worktree/profile paths and leaves sentinels intact", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      const existingWorktree = path.join(dir, ".existing-worktree");
      mkdirSync(existingWorktree);
      writeFileSync(path.join(existingWorktree, "sentinel.txt"), "keep me\n");
      const refusedWorktree = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        worktree: existingWorktree,
        runner: () => ({ status: 0 }),
      });
      assert.equal(refusedWorktree.code, 3);
      assert.match(
        refusedWorktree.errors.join("\n"),
        /VERIFY-RANGE-WORKTREE-EXISTS/,
      );
      assert.equal(
        readFileSync(path.join(existingWorktree, "sentinel.txt"), "utf8"),
        "keep me\n",
      );
      assert.deepEqual(readdirSync(existingWorktree), ["sentinel.txt"]);

      const existingProfile = path.join(dir, ".existing-profile");
      mkdirSync(existingProfile);
      writeFileSync(
        path.join(existingProfile, "profile-sentinel.txt"),
        "real profile\n",
      );
      const freshWorktree = path.join(dir, ".must-not-be-created");
      const refusedProfile = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        full: true,
        worktree: freshWorktree,
        profile: existingProfile,
        env: FULL_ENV,
        runner: () => ({ status: 0 }),
      });
      assert.equal(refusedProfile.code, 3);
      assert.match(
        refusedProfile.errors.join("\n"),
        /VERIFY-RANGE-PROFILE-EXISTS/,
      );
      assert.equal(
        readFileSync(
          path.join(existingProfile, "profile-sentinel.txt"),
          "utf8",
        ),
        "real profile\n",
      );
      assert.isFalse(existsSync(freshWorktree));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses unique mkdtemp directories and never touches the legacy fixed path", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      const legacy = path.join(dir, ".scaffold/verify-range/work");
      mkdirSync(legacy, { recursive: true });
      writeFileSync(path.join(legacy, "sentinel.txt"), "legacy work\n");
      const result = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        runner: () => ({ status: 0 }),
      });
      assert.equal(result.code, 0, JSON.stringify(result.errors));
      assert.equal(
        readFileSync(path.join(legacy, "sentinel.txt"), "utf8"),
        "legacy work\n",
      );
      assert.equal(result.receipt.worktree, result.receipt.worktree.trim());
      assert.notEqual(
        path.resolve(result.receipt.worktree),
        path.resolve(legacy),
      );
      assert.isFalse(existsSync(result.receipt.worktree));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps both worktree and profile with --keep and skips cleanup", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      const worktree = path.join(dir, ".kept-worktree");
      const profile = path.join(dir, ".kept-profile");
      const result = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        full: true,
        keep: true,
        worktree,
        profile,
        env: FULL_ENV,
        runner: (command: string, args: string[], context: RunnerContext) => {
          if (command === "pnpm" && args[0] === "integrations:build") {
            writeIntegrationManifest(context.cwd, { rev: context.rev });
          }
          if (command === "pnpm" && args[0] === "test") {
            mkdirSync(path.join(context.cwd, ".scaffold", "test", "profile"), {
              recursive: true,
            });
          }
          return { status: 0 };
        },
      });
      assert.equal(result.code, 0, JSON.stringify(result.errors));
      assert.isTrue(result.receipt.keep);
      assert.deepEqual(result.receipt.cleanup, []);
      assert.equal(result.receipt.worktree, worktree);
      assert.equal(result.receipt.profileEnv, profile);
      assert.equal(
        result.receipt.profile,
        path.join(worktree, ".scaffold", "test", "profile"),
      );
      assert.isTrue(existsSync(path.join(worktree, "a.txt")));
      assert.isTrue(existsSync(profile));
      assert.isTrue(existsSync(result.receipt.profile));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports directory creation failures without deleting the blocking file", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      const blocker = path.join(dir, "blocker-file");
      writeFileSync(blocker, "do not delete\n");
      const explicit = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        worktree: path.join(blocker, "worktree"),
        runner: () => ({ status: 0 }),
      });
      assert.equal(explicit.code, 3);
      assert.match(explicit.errors.join("\n"), /VERIFY-RANGE-WORKTREE-CREATE/);
      assert.equal(readFileSync(blocker, "utf8"), "do not delete\n");

      const second = makeRepo();
      try {
        const scaffoldBlocker = path.join(second.dir, ".scaffold");
        writeFileSync(scaffoldBlocker, "scaffold blocker\n");
        const defaultFailure = verifyCommitRange({
          root: second.dir,
          base: second.base,
          head: second.broken,
          runner: () => ({ status: 0 }),
        });
        assert.equal(defaultFailure.code, 3);
        assert.match(
          defaultFailure.errors.join("\n"),
          /VERIFY-RANGE-WORKTREE-CREATE/,
        );
        assert.equal(
          readFileSync(scaffoldBlocker, "utf8"),
          "scaffold blocker\n",
        );
      } finally {
        rmSync(second.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses cleanup when the owner marker is tampered with", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      const worktree = path.join(dir, ".work-tampered");
      let markerPath: string | null = null;
      const result = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        worktree,
        runner: (_command: string, _args: string[], context: RunnerContext) => {
          if (!markerPath) {
            const gitDir = path.resolve(
              git(context.cwd, ["rev-parse", "--absolute-git-dir"]).trim(),
            );
            markerPath = path.join(gitDir, "banyan-verify-range-owner.json");
            writeFileSync(markerPath, "tampered\n");
          }
          return { status: 0 };
        },
      });
      assert.equal(result.code, 3);
      assert.match(result.errors.join("\n"), /VERIFY-RANGE-CLEANUP/);
      assert.match(result.errors.join("\n"), /VERIFY-RANGE-OWNERSHIP/);
      assert.isTrue(existsSync(worktree));
      if (markerPath === null) throw new Error("owner marker not located");
      assert.equal(readFileSync(markerPath, "utf8"), "tampered\n");
      assert.isTrue(existsSync(path.join(worktree, "a.txt")));
      assert.isFalse(result.receipt.results[0].ok);
      assert.equal(result.receipt.results[0].step, "ownership");
      assert.isFalse(result.receipt.cleanup[0].ok);
      assert.isTrue(result.receipt.cleanup[0].kept);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("re-checks ownership before the next SHA checkout and clean", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken, head } = makeRepo();
    try {
      const worktree = path.join(dir, ".work-next-sha");
      let markerPath: string | null = null;
      const gitWithTamperAfterStatus = (root: string, args: string[]) => {
        const output = git(root, args);
        if (
          markerPath === null &&
          args[0] === "status" &&
          path.resolve(root) === path.resolve(worktree)
        ) {
          const gitDir = path.resolve(
            git(worktree, ["rev-parse", "--absolute-git-dir"]).trim(),
          );
          markerPath = path.join(gitDir, "banyan-verify-range-owner.json");
          writeFileSync(markerPath, "tampered\n");
        }
        return output;
      };
      const result = verifyCommitRange({
        root: dir,
        base,
        head,
        worktree,
        git: gitWithTamperAfterStatus,
        runner: (_command: string, _args: string[], context: RunnerContext) => {
          if (context.rev === broken) {
            writeFileSync(
              path.join(context.cwd, "untracked-sentinel.txt"),
              "keep\n",
            );
          }
          return { status: 0 };
        },
      });
      assert.equal(result.code, 3);
      assert.match(result.receipt.reason, /refusing checkout\/clean/);
      assert.lengthOf(result.receipt.results, 1);
      assert.equal(result.receipt.results[0].rev, broken);
      assert.isTrue(existsSync(worktree));
      assert.equal(readFileSync(path.join(worktree, "a.txt"), "utf8"), "b\n");
      assert.isTrue(existsSync(path.join(worktree, "untracked-sentinel.txt")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses cleanup when the created path is replaced by a symlink", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      const sentinel = path.join(dir, ".sentinel-dir");
      mkdirSync(sentinel);
      writeFileSync(path.join(sentinel, "sentinel.txt"), "safe\n");
      const probe = path.join(dir, ".symlink-probe");
      try {
        symlinkSync(
          sentinel,
          probe,
          process.platform === "win32" ? "junction" : "dir",
        );
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          ["EPERM", "EACCES", "ENOSYS"].includes(String(error.code))
        ) {
          this.skip();
          return;
        }
        throw error;
      }
      const worktree = path.join(dir, ".work-replaced");
      const moved = path.join(dir, ".work-moved");
      let swapped = false;
      const result = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        worktree,
        runner: (_command: string, _args: string[], context: RunnerContext) => {
          if (!swapped) {
            swapped = true;
            renameSync(context.cwd, moved);
            symlinkSync(
              sentinel,
              context.cwd,
              process.platform === "win32" ? "junction" : "dir",
            );
          }
          return { status: 0 };
        },
      });
      assert.equal(result.code, 3);
      assert.match(result.errors.join("\n"), /VERIFY-RANGE-CLEANUP/);
      assert.equal(
        readFileSync(path.join(sentinel, "sentinel.txt"), "utf8"),
        "safe\n",
      );
      assert.isTrue(existsSync(path.join(moved, "a.txt")));
      assert.match(
        result.receipt.cleanup[0].error,
        /real path changed|no longer a plain directory/,
      );
      assert.isFalse(result.receipt.cleanup[0].ok);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the worktree and reports when git worktree remove fails", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { dir, base, broken } = makeRepo();
    try {
      const worktree = path.join(dir, ".work-remove-fails");
      const gitWithFailedRemove = (root: string, args: string[]) => {
        if (args[0] === "worktree" && args[1] === "remove") {
          throw new Error("simulated git worktree remove failure");
        }
        return git(root, args);
      };
      const result = verifyCommitRange({
        root: dir,
        base,
        head: broken,
        worktree,
        git: gitWithFailedRemove,
        runner: () => ({ status: 0 }),
      });
      assert.equal(result.code, 3);
      assert.match(result.errors.join("\n"), /VERIFY-RANGE-CLEANUP/);
      assert.match(
        result.errors.join("\n"),
        /simulated git worktree remove failure/,
      );
      assert.isTrue(existsSync(worktree));
      assert.isTrue(existsSync(path.join(worktree, "a.txt")));
      assert.isTrue(existsSync(path.join(worktree, ".git")));
      assert.isFalse(result.receipt.cleanup[0].ok);
      assert.isTrue(result.receipt.cleanup[0].kept);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks out each commit's submodule gitlink and re-checks pins before R1", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { container, dir, base, rev1, rev2, s1, s2 } = makeSubmoduleRepo();
    try {
      const builds: Array<{ rev: string; expected: string; actual: string }> =
        [];
      const worktree = path.join(container, "worktree");
      const result = verifyCommitRange({
        root: dir,
        base,
        head: rev2,
        full: true,
        worktree,
        env: FULL_ENV,
        git: (root: string, args: string[]) => git(root, args),
        runner: (command: string, args: string[], context: RunnerContext) => {
          if (command === "pnpm" && args[0] === "integrations:build") {
            const submodule = path.join(
              context.cwd,
              "integrations/Banyan-for-WPS",
            );
            const line = git(context.cwd, [
              "ls-tree",
              "HEAD",
              "integrations/Banyan-for-WPS",
            ]).trim();
            const expected = line.split(/\s+/)[2];
            const actual = git(submodule, ["rev-parse", "HEAD"]).trim();
            builds.push({ rev: context.rev, expected, actual });
            writeIntegrationManifest(context.cwd, {
              rev: context.rev,
              pin: expected,
            });
          }
          return { status: 0 };
        },
      });
      assert.equal(result.code, 0, JSON.stringify(result.errors));
      assert.deepEqual(builds, [
        { rev: rev1, expected: s1, actual: s1 },
        { rev: rev2, expected: s2, actual: s2 },
      ]);
      assert.lengthOf(result.receipt.results, 2);
      assert.deepEqual(result.receipt.results[0].pins, [
        {
          path: "integrations/Banyan-for-WPS",
          expected: s1,
          actual: s1,
          ok: true,
        },
      ]);
      assert.deepEqual(result.receipt.results[1].pins, [
        {
          path: "integrations/Banyan-for-WPS",
          expected: s2,
          actual: s2,
          ok: true,
        },
      ]);
      assert.notEqual(
        result.receipt.results[0].assets.sha256,
        result.receipt.results[1].assets.sha256,
      );
      for (const entry of result.receipt.results) {
        assert.equal(entry.assets.source, "built-from-commit-gitlinks");
        assert.isTrue(entry.assets.verified);
        assert.isTrue(
          entry.steps.some(
            (step: { command: string }) =>
              step.command ===
              "git submodule update --init --recursive --force",
          ),
        );
      }
    } finally {
      rmSync(container, { recursive: true, force: true });
    }
  });

  it("fails the commit when submodule pins drift during integrations verification", async function () {
    const { verifyCommitRange } = await loadVerifyModule();
    const { container, dir, base, rev1, s2 } = makeSubmoduleRepo();
    try {
      const worktree = path.join(container, "drift-worktree");
      const result = verifyCommitRange({
        root: dir,
        base,
        head: rev1,
        full: true,
        worktree,
        env: FULL_ENV,
        git: (root: string, args: string[]) => git(root, args),
        runner: (command: string, args: string[], context: RunnerContext) => {
          if (command === "pnpm" && args[0] === "integrations:build") {
            writeIntegrationManifest(context.cwd, { rev: context.rev });
          }
          if (command === "pnpm" && args[0] === "verify:integrations") {
            git(path.join(context.cwd, "integrations/Banyan-for-WPS"), [
              "checkout",
              "-q",
              "--detach",
              s2,
            ]);
          }
          return { status: 0 };
        },
      });
      assert.equal(result.code, 1);
      assert.lengthOf(result.receipt.results, 1);
      const entry = result.receipt.results[0];
      assert.isFalse(entry.ok);
      assert.equal(entry.step, "pins");
      assert.isFalse(entry.pins[0].ok);
      assert.notEqual(entry.pins[0].expected, entry.pins[0].actual);
      assert.match(
        result.errors.join("\n"),
        /VERIFY-RANGE-PINS|failed at pins/,
      );
    } finally {
      rmSync(container, { recursive: true, force: true });
    }
  });

  it("prevents concurrent runs from reusing the same explicit worktree", async function () {
    const { dir, base, broken } = makeRepo();
    const worktree = path.join(dir, ".race-worktree");
    try {
      const runChild = () =>
        new Promise<{ code: number; stdout: string; stderr: string }>(
          (resolve, reject) => {
            const script = `
import { verifyCommitRange } from ${JSON.stringify(VERIFIER_URL)};
const result = verifyCommitRange({
  root: ${JSON.stringify(dir)},
  base: ${JSON.stringify(base)},
  head: ${JSON.stringify(broken)},
  worktree: ${JSON.stringify(worktree)},
  keep: true,
  runner: () => ({ status: 0 }),
  env: { PATH: process.env.PATH, TZ: "UTC" },
});
process.stdout.write(JSON.stringify({
  code: result.code,
  errors: result.errors,
  receipt: result.receipt?.receipt,
  worktree: result.receipt?.worktree,
}));
`;
            const child = spawn(
              process.execPath,
              ["--input-type=module", "-e", script],
              {
                cwd: dir,
                env: process.env,
                stdio: ["ignore", "pipe", "pipe"],
              },
            );
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (chunk) => {
              stdout += chunk;
            });
            child.stderr.on("data", (chunk) => {
              stderr += chunk;
            });
            child.on("error", reject);
            child.on("close", (code) => {
              resolve({ code: code ?? 1, stdout, stderr });
            });
          },
        );
      const [first, second] = await Promise.all([runChild(), runChild()]);
      assert.equal(first.code, 0, first.stderr);
      assert.equal(second.code, 0, second.stderr);
      const outcomes = [JSON.parse(first.stdout), JSON.parse(second.stdout)];
      assert.deepEqual(outcomes.map((outcome) => outcome.code).sort(), [0, 3]);
      const failed = outcomes.find((outcome) => outcome.code === 3);
      assert.match(failed.errors.join("\n"), /VERIFY-RANGE-WORKTREE-EXISTS/);
      assert.isTrue(existsSync(worktree));
      assert.isTrue(existsSync(path.join(worktree, ".git")));
      assert.notEqual(outcomes[0].receipt, outcomes[1].receipt);
      assert.isTrue(existsSync(outcomes[0].receipt));
      assert.isTrue(existsSync(outcomes[1].receipt));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects three-dot and multi-segment CLI ranges", async function () {
    const { parseRange, main } = await loadVerifyModule();
    const { dir, base, head } = makeRepo();
    try {
      assert.isNull(parseRange(`${base}...${head}`));
      assert.isNull(parseRange(`${base}..${head}..extra`));
      assert.isNull(parseRange("a.."));
      assert.isNull(parseRange("..b"));
      assert.deepEqual(parseRange("v0.6.0..HEAD"), {
        base: "v0.6.0",
        head: "HEAD",
      });
      assert.equal(
        main(["--range", `${base}...${head}`], {
          root: dir,
          runner: () => ({ status: 0 }),
        }),
        2,
      );
      assert.equal(
        main(["--range", `${base}..${head}..extra`], {
          root: dir,
          runner: () => ({ status: 0 }),
        }),
        2,
      );
      assert.isFalse(existsSync(path.join(dir, ".scaffold")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never copies .env into the worktree and only passes allowlisted env", async function () {
    const { verifyCommitRange, allowlistedEnv } = await loadVerifyModule();
    const { dir, base, head } = makeRepo();
    try {
      writeFileSync(path.join(dir, ".env"), "SECRET=local\n");
      const seen: Array<Record<string, string | undefined>> = [];
      const result = verifyCommitRange({
        root: dir,
        base,
        head,
        keep: true,
        worktree: path.join(dir, ".work"),
        env: { ...process.env, MY_SECRET: "nope", TZ: "UTC" },
        runner: (
          _command: string,
          _args: string[],
          context: { env: Record<string, string | undefined> },
        ) => {
          seen.push(context.env);
          return { status: 0 };
        },
      });
      assert.equal(result.code, 0);
      assert.isFalse(existsSync(path.join(dir, ".work", ".env")));
      assert.isUndefined(seen[0].MY_SECRET);
      assert.equal(seen[0].TZ, "UTC");
      assert.equal(seen[0].PATH, process.env.PATH);
      assert.isUndefined(allowlistedEnv({ MY_SECRET: "x" }).MY_SECRET);
      assert.isTrue(existsSync(path.join(dir, ".work")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
