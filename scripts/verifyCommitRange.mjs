#!/usr/bin/env node
/**
 * Verify that every commit in a range passes the requested gates (F1/S6).
 *
 * Each run creates its own worktree (and profile in `--full`) instead of reusing fixed paths.
 * By default the directories are unique `mkdtemp` paths under `.scaffold/verify-range/`;
 * explicit `--worktree` / `--profile` paths must not exist yet and are created exclusively.
 * Cleanup verifies ownership markers and the recorded real paths first. A failed
 * `git worktree remove --force` keeps the worktree in place and reports it; it is never
 * replaced by a recursive delete.
 *
 * Fast mode is a preflight only. It copies the main worktree's ignored integration assets
 * into the per-commit worktree so `tsc` can resolve the generated manifest, and records that
 * source as unverified (`assets.verified: false`). Full mode rebuilds the assets for each
 * commit from the submodule gitlinks at that SHA, runs `integrations:build` and
 * `verify:integrations`, re-checks the submodule pins, and only then runs R1:
 *   tsc -> lint:check -> test:node -> build -> test --no-watch
 * Full mode requires BANYAN_VERIFY_FULL_ACCEPT=1 and an explicitly exported
 * ZOTERO_PLUGIN_ZOTERO_BIN_PATH; it never uses the main worktree's built assets.
 *
 * `.env` is never copied into the worktree; only allowlisted environment variables reach the
 * commands, and `pnpm install` alone gets `CI=1` so its `prepare` hook cannot write shared Git
 * hooks. The Zotero scaffold test runs against `<worktree>/.scaffold/test/profile`; the receipt
 * records that real directory separately from the isolated `ZOTERO_PLUGIN_PROFILE_PATH` env.
 * Receipts are written with exclusive create and never overwrite an existing file,
 * recording resolved/actual SHAs, the expected commit set, per-step results and per-commit
 * dependency and asset digests. An empty range fails. A budget or `--max-commits` overflow
 * exits 3 (inconclusive), never 0.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWNER_MARKER = "banyan-verify-range-owner.json";
const ENV_ALLOWLIST = [
  "ZOTERO_PLUGIN_ZOTERO_BIN_PATH",
  "ZOTERO_PLUGIN_PROFILE_PATH",
  "BANYAN_PROD_TIMEOUT_MS",
  "TZ",
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "ComSpec",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
];
const FAST_GATES = [
  ["pnpm", ["check:generated"]],
  ["npx", ["tsc", "--noEmit"]],
  ["pnpm", ["lint:main"]],
  ["pnpm", ["typecheck:tests"]],
  ["pnpm", ["test:node"]],
];
const R1_GATES = [
  ["npx", ["tsc", "--noEmit"]],
  ["pnpm", ["lint:check"]],
  ["pnpm", ["test:node"]],
  ["pnpm", ["build"]],
  ["pnpm", ["test", "--no-watch"]],
];

function gitEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv(),
  });
}

function defaultRunner(command, args, context) {
  return spawnSync(command, args, {
    cwd: context.cwd,
    env: context.env,
    stdio: "inherit",
    shell: true,
  });
}

export function allowlistedEnv(env = process.env) {
  const filtered = {};
  const keys = Object.keys(env);
  for (const wanted of ENV_ALLOWLIST) {
    const actual = keys.find((key) => key.toLowerCase() === wanted.toLowerCase());
    if (actual !== undefined) filtered[wanted] = env[actual];
  }
  return filtered;
}

export function dependencyHash(root) {
  const hash = createHash("sha256");
  for (const file of ["package.json", "pnpm-lock.yaml"]) {
    const full = path.join(root, file);
    if (existsSync(full)) hash.update(readFileSync(full));
  }
  return hash.digest("hex");
}

export function integrationAssetHash(root) {
  const dir = path.join(root, "addon", "content", "integration");
  if (!existsSync(dir)) return null;
  const hash = createHash("sha256");
  const walk = (current) => {
    for (const name of readdirSync(current).sort()) {
      const full = path.join(current, name);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else hash.update(path.relative(dir, full)).update(readFileSync(full));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function pathPresent(target) {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    return error?.code !== "ENOENT" && error?.code !== "ENOTDIR";
  }
}

function assertExplicitPathFree(target, kind) {
  if (!target) return;
  let exists = false;
  try {
    lstatSync(target);
    exists = true;
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
      throw new Error(`VERIFY-RANGE-${kind}-CREATE: ${error.message}`);
    }
  }
  if (exists) {
    throw new Error(`VERIFY-RANGE-${kind}-EXISTS: ${target} already exists; refusing to reuse or modify it`);
  }
}

function claimOwnedDir(root, explicitPath, kind) {
  const label = kind.toUpperCase();
  let target;
  if (explicitPath !== undefined) {
    target = path.resolve(explicitPath);
    try {
      mkdirSync(path.dirname(target), { recursive: true });
      mkdirSync(target);
    } catch (error) {
      let targetExists = false;
      try {
        lstatSync(target);
        targetExists = true;
      } catch {
        targetExists = false;
      }
      if (targetExists) {
        throw new Error(`VERIFY-RANGE-${label}-EXISTS: ${target} already exists; refusing to reuse or modify it`);
      }
      throw new Error(`VERIFY-RANGE-${label}-CREATE: ${error.message}`);
    }
  } else {
    try {
      const base = path.join(root, ".scaffold", "verify-range");
      mkdirSync(base, { recursive: true });
      target = mkdtempSync(path.join(base, `${kind}-`));
    } catch (error) {
      throw new Error(`VERIFY-RANGE-${label}-CREATE: ${error.message}`);
    }
  }
  return {
    kind,
    path: target,
    real: realpathSync(target),
    token: randomUUID(),
    explicit: explicitPath !== undefined,
    created: true,
    registered: false,
  };
}

function writeOwnerMarker(dir, record) {
  writeFileSync(
    path.join(dir, OWNER_MARKER),
    `${JSON.stringify({ token: record.token, kind: record.kind, path: record.real })}\n`,
    "utf8",
  );
}

function ownerMarkerError(dir, record) {
  const file = path.join(dir, OWNER_MARKER);
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return "owner marker is not a regular file";
    const marker = JSON.parse(readFileSync(file, "utf8"));
    if (marker.token !== record.token || marker.kind !== record.kind || marker.path !== record.real) {
      return "owner marker does not match this run";
    }
    return null;
  } catch (error) {
    return `owner marker unreadable (${error.message})`;
  }
}

function pathOwnershipError(record) {
  try {
    const stat = lstatSync(record.path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return "path is no longer a plain directory";
    if (realpathSync(record.path) !== record.real) return "real path changed";
  } catch (error) {
    return `path unavailable (${error.message})`;
  }
  return null;
}

function readWorktreeGitDir(worktree) {
  const file = path.join(worktree, ".git");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(".git is not a regular file");
  const line = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .find((entry) => entry.startsWith("gitdir:"));
  if (!line) throw new Error(".git has no gitdir line");
  return realpathSync(path.resolve(worktree, line.slice("gitdir:".length).trim()));
}

function readWorktreeHead(record) {
  try {
    const head = readFileSync(path.join(record.gitDir, "HEAD"), "utf8").trim();
    return /^[0-9a-f]{40,64}$/.test(head) ? head : null;
  } catch {
    return null;
  }
}

function worktreeOwnershipError(record) {
  const pathError = pathOwnershipError(record);
  if (pathError) return pathError;
  let gitDir;
  try {
    gitDir = readWorktreeGitDir(record.path);
  } catch (error) {
    return `worktree metadata unavailable (${error.message})`;
  }
  if (gitDir !== record.gitDir) return "worktree git dir changed";
  return ownerMarkerError(record.gitDir, record);
}

function cleanupProfile(record) {
  const ownership = pathOwnershipError(record) ?? ownerMarkerError(record.path, record);
  if (ownership) {
    return {
      kind: "profile",
      path: record.path,
      ok: false,
      kept: true,
      error: `VERIFY-RANGE-CLEANUP: profile ${record.path} kept: ${ownership}`,
    };
  }
  try {
    rmSync(record.path, { recursive: true, force: false });
  } catch (error) {
    return {
      kind: "profile",
      path: record.path,
      ok: false,
      kept: true,
      error: `VERIFY-RANGE-CLEANUP: profile removal failed for ${record.path}; kept in place: ${error.message}`,
    };
  }
  if (pathPresent(record.path)) {
    return {
      kind: "profile",
      path: record.path,
      ok: false,
      kept: true,
      error: `VERIFY-RANGE-CLEANUP: profile ${record.path} still exists after removal`,
    };
  }
  return { kind: "profile", path: record.path, ok: true };
}

function cleanupWorktree(root, record, gitFn) {
  if (!record.registered) {
    const pathError = pathOwnershipError(record);
    if (pathError) {
      return {
        kind: "worktree",
        path: record.path,
        ok: false,
        kept: true,
        error: `VERIFY-RANGE-CLEANUP: worktree ${record.path} kept: ${pathError}`,
      };
    }
    try {
      if (readdirSync(record.path).length === 0) {
        rmdirSync(record.path);
        return { kind: "worktree", path: record.path, ok: true };
      }
    } catch (error) {
      return {
        kind: "worktree",
        path: record.path,
        ok: false,
        kept: true,
        error: `VERIFY-RANGE-CLEANUP: worktree ${record.path} kept after failed setup: ${error.message}`,
      };
    }
    return {
      kind: "worktree",
      path: record.path,
      ok: false,
      kept: true,
      error: `VERIFY-RANGE-CLEANUP: worktree ${record.path} kept because it is not empty after failed setup`,
    };
  }
  const ownership = worktreeOwnershipError(record);
  if (ownership) {
    return {
      kind: "worktree",
      path: record.path,
      ok: false,
      kept: true,
      error: `VERIFY-RANGE-CLEANUP: worktree ${record.path} kept: ${ownership}`,
    };
  }
  try {
    gitFn(root, ["worktree", "remove", "--force", record.path]);
  } catch (error) {
    const detail = error?.stderr ? String(error.stderr).trim() : error.message;
    return {
      kind: "worktree",
      path: record.path,
      ok: false,
      kept: true,
      error: `VERIFY-RANGE-CLEANUP: git worktree remove failed for ${record.path}; kept in place: ${detail}`,
    };
  }
  if (pathPresent(record.path)) {
    return {
      kind: "worktree",
      path: record.path,
      ok: false,
      kept: true,
      error: `VERIFY-RANGE-CLEANUP: git worktree remove reported success but ${record.path} still exists`,
    };
  }
  return { kind: "worktree", path: record.path, ok: true };
}

function prepareFastAssets(root, worktree) {
  const existing = integrationAssetHash(worktree);
  if (existing) {
    return { source: "commit-tree", sha256: existing, verified: false };
  }
  const source = path.join(root, "addon", "content", "integration");
  if (!existsSync(source)) {
    return { source: "missing", sha256: null, verified: false };
  }
  const target = path.join(worktree, "addon", "content", "integration");
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true });
  return { source: "main-worktree", sha256: integrationAssetHash(worktree), verified: false };
}

function readGitlinks(worktree, rev, gitFn) {
  const tree = gitFn(worktree, ["ls-tree", "-r", rev]);
  const gitlinks = [];
  for (const line of tree.split(/\r?\n/)) {
    const match = /^160000 commit ([0-9a-f]+)\t(.+)$/.exec(line);
    if (match) gitlinks.push({ path: match[2], expected: match[1] });
  }
  return gitlinks;
}

function verifySubmodulePins(worktree, gitlinks, gitFn) {
  return gitlinks.map((link) => {
    let actual = null;
    try {
      actual = gitFn(path.join(worktree, link.path), ["rev-parse", "HEAD"]).trim();
    } catch {
      actual = null;
    }
    return { ...link, actual, ok: actual === link.expected };
  });
}

function trackedStatus(worktree, gitFn) {
  try {
    return {
      ok: true,
      changes: gitFn(worktree, [
        "status",
        "--porcelain",
        "--untracked-files=no",
        "--ignore-submodules=all",
      ]).trim(),
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function recordRunnerStep(runner, result, command, args, context) {
  let step;
  try {
    step = runner(command, args, context);
  } catch (error) {
    step = { status: 1, error };
  }
  const status = Number.isInteger(step?.status) ? step.status : 1;
  const label = `${command} ${args.join(" ")}`;
  result.steps.push({ command: label, status });
  if (status !== 0) {
    if (step?.error instanceof Error) result.error = step.error.message;
    else if (step?.error) result.error = String(step.error);
  }
  return { status, label };
}

function writeReceipt(root, receipt) {
  const dir = path.join(root, ".scaffold", "receipts");
  mkdirSync(dir, { recursive: true });
  const prefix = `commit-range-${receipt.base.slice(0, 7)}-${receipt.head.slice(0, 7)}`;
  const body = `${JSON.stringify(receipt, null, 2)}\n`;
  for (let index = 0; index < 1000; index += 1) {
    const file = path.join(dir, `${prefix}${index === 0 ? "" : `-${index}`}.json`);
    let fd;
    try {
      fd = openSync(file, "wx");
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }
    try {
      writeFileSync(fd, body, "utf8");
    } finally {
      closeSync(fd);
    }
    return file;
  }
  throw new Error(`VERIFY-RANGE-RECEIPT: cannot allocate a unique receipt name for ${prefix}`);
}

function finalize(receipt, root, now) {
  receipt.finishedAt = new Date(now()).toISOString();
  const cleanupErrors = receipt.cleanup.filter((entry) => entry && !entry.ok);
  if (cleanupErrors.length && receipt.code === 0) receipt.code = 3;
  const errors = [];
  if (receipt.reason) errors.push(receipt.reason);
  for (const result of receipt.results) {
    if (result.ok) continue;
    const at = result.step ?? result.steps.at(-1)?.command ?? "unknown";
    errors.push(
      `VERIFY-RANGE-FAILED: ${result.rev} failed at ${at}${result.error ? ` (${result.error})` : ""}`,
    );
  }
  for (const entry of cleanupErrors) errors.push(entry.error);
  receipt.errors = errors;
  try {
    receipt.receipt = writeReceipt(root, receipt);
  } catch (error) {
    const message = `VERIFY-RANGE-RECEIPT: ${error.message}`;
    errors.push(message);
    receipt.errors = errors;
    if (receipt.code === 0) receipt.code = 3;
  }
  return { code: receipt.code, receipt, errors };
}

export function verifyCommitRange({
  root = ROOT,
  base,
  head,
  runner = defaultRunner,
  git: gitFn = git,
  env = process.env,
  maxCommits = 50,
  budgetMinutes = 60,
  worktree,
  profile,
  keep = false,
  full = false,
  now = () => Date.now(),
} = {}) {
  if (!base || !head) {
    return { code: 2, errors: ["VERIFY-RANGE-ARGS: --range <base>..<head> is required"] };
  }
  if (full) {
    if (env.BANYAN_VERIFY_FULL_ACCEPT !== "1") {
      return {
        code: 3,
        errors: ["VERIFY-RANGE-FULL-ACCEPT: set BANYAN_VERIFY_FULL_ACCEPT=1 on the release machine"],
      };
    }
    if (!allowlistedEnv(env).ZOTERO_PLUGIN_ZOTERO_BIN_PATH) {
      return {
        code: 3,
        errors: [
          "VERIFY-RANGE-ZOTERO: ZOTERO_PLUGIN_ZOTERO_BIN_PATH must be exported explicitly; the verifier never copies .env",
        ],
      };
    }
  }
  root = path.resolve(root);
  const started = now();
  let resolvedBase;
  let resolvedHead;
  let revs;
  try {
    resolvedBase = gitFn(root, ["rev-parse", base]).trim();
    resolvedHead = gitFn(root, ["rev-parse", head]).trim();
    revs = gitFn(root, ["rev-list", "--reverse", `${resolvedBase}..${resolvedHead}`])
      .split(/\r?\n/)
      .filter(Boolean);
  } catch (error) {
    return { code: 2, errors: [`VERIFY-RANGE-REV: ${error.message}`] };
  }
  const receipt = {
    version: 2,
    base: resolvedBase,
    head: resolvedHead,
    mode: full ? "full" : "fast",
    preflight: !full,
    assetPolicy: full ? "per-commit-gitlink-build" : "fast-preflight-main-worktree-copy",
    expectedCommits: revs,
    envAllowlist: Object.keys(allowlistedEnv(env)),
    keep,
    worktree: null,
    profile: full ? null : undefined,
    profileEnv: full ? null : undefined,
    runtime: full ? null : undefined,
    startedAt: new Date(started).toISOString(),
    finishedAt: null,
    results: [],
    cleanup: [],
    code: 0,
  };
  if (revs.length === 0) {
    receipt.code = 2;
    receipt.reason = `VERIFY-RANGE-EMPTY: ${resolvedBase}..${resolvedHead} contains no commits`;
    return finalize(receipt, root, now);
  }
  if (revs.length > maxCommits) {
    receipt.code = 3;
    receipt.reason = `VERIFY-RANGE-BUDGET: ${revs.length} commits exceed --max-commits ${maxCommits}`;
    return finalize(receipt, root, now);
  }

  let worktreeRecord = null;
  let profileRecord = null;
  try {
    const explicitWorktree = worktree === undefined ? undefined : path.resolve(worktree);
    const explicitProfile = full && profile !== undefined ? path.resolve(profile) : undefined;
    if (full && explicitWorktree && explicitProfile && samePath(explicitWorktree, explicitProfile)) {
      throw new Error("VERIFY-RANGE-PATHS-CONFLICT: --worktree and --profile must be distinct paths");
    }
    assertExplicitPathFree(explicitWorktree, "WORKTREE");
    if (explicitProfile) assertExplicitPathFree(explicitProfile, "PROFILE");

    worktreeRecord = claimOwnedDir(root, explicitWorktree, "worktree");
    receipt.worktree = worktreeRecord.path;
    try {
      gitFn(root, ["worktree", "add", "--detach", worktreeRecord.path, "HEAD"]);
    } catch (error) {
      throw new Error(`VERIFY-RANGE-WORKTREE-ADD: ${error.message}`);
    }
    worktreeRecord.registered = true;
    worktreeRecord.real = realpathSync(worktreeRecord.path);
    try {
      worktreeRecord.gitDir = readWorktreeGitDir(worktreeRecord.path);
    } catch (error) {
      throw new Error(`VERIFY-RANGE-WORKTREE-GITDIR: ${error.message}`);
    }
    writeOwnerMarker(worktreeRecord.gitDir, worktreeRecord);

    if (full) {
      profileRecord = claimOwnedDir(root, explicitProfile, "profile");
      writeOwnerMarker(profileRecord.path, profileRecord);
      // The Zotero scaffold test runner hardcodes `.scaffold/test/profile` under its cwd
      // (the worktree), so that is the actual runtime profile. Keep the env path isolated
      // but record it separately instead of presenting it as the test profile.
      const runtimeProfile = path.join(worktreeRecord.path, ".scaffold", "test", "profile");
      const runtimeData = path.join(worktreeRecord.path, ".scaffold", "test", "data");
      const runtimePlugin = path.join(worktreeRecord.path, ".scaffold", "test", "resource");
      receipt.profile = runtimeProfile;
      receipt.profileEnv = profileRecord.path;
      receipt.runtime = { profile: runtimeProfile, data: runtimeData, plugin: runtimePlugin };
    }

    const runEnv = full
      ? { ...allowlistedEnv(env), ZOTERO_PLUGIN_PROFILE_PATH: profileRecord.path }
      : allowlistedEnv(env);
    let installedHash = null;

    for (const rev of revs) {
      if (now() - started > budgetMinutes * 60_000) {
        receipt.code = 3;
        receipt.reason = `VERIFY-RANGE-BUDGET: exceeded --budget-minutes ${budgetMinutes}`;
        break;
      }
      const beforeCheckout = worktreeOwnershipError(worktreeRecord);
      if (beforeCheckout) {
        receipt.code = 3;
        receipt.reason = `VERIFY-RANGE-OWNERSHIP: refusing checkout/clean for ${rev}: ${beforeCheckout}`;
        break;
      }
      let result;
      try {
        gitFn(worktreeRecord.path, ["checkout", "--detach", "--force", rev]);
        const actualRev =
          readWorktreeHead(worktreeRecord) ??
          gitFn(worktreeRecord.path, ["rev-parse", "HEAD"]).trim();
        const beforeClean = worktreeOwnershipError(worktreeRecord);
        if (beforeClean) {
          receipt.code = 3;
          receipt.reason = `VERIFY-RANGE-OWNERSHIP: refusing clean for ${rev}: ${beforeClean}`;
          break;
        }
        gitFn(worktreeRecord.path, ["clean", "-fdx", "-e", "node_modules"]);
        result = {
          rev,
          actualRev,
          ok: true,
          dependencyHash: dependencyHash(worktreeRecord.path),
          assets: null,
          steps: [],
        };
      } catch (error) {
        receipt.code = 3;
        receipt.reason = `VERIFY-RANGE-CHECKOUT: ${error.message}`;
        break;
      }
      receipt.results.push(result);
      if (result.actualRev !== rev) {
        result.ok = false;
        result.step = "checkout";
        result.error = `VERIFY-RANGE-SHA: expected ${rev}, checked out ${result.actualRev}`;
        receipt.code = 1;
        break;
      }

      let fullGitlinks = [];
      if (full) {
        try {
          fullGitlinks = readGitlinks(worktreeRecord.path, rev, gitFn);
        } catch (error) {
          result.ok = false;
          result.step = "submodules";
          result.error = `VERIFY-RANGE-SUBMODULES: cannot read gitlinks: ${error.message}`;
          receipt.code = 3;
          receipt.reason = result.error;
          break;
        }
        if (fullGitlinks.length > 0) {
          let submoduleError = null;
          const updateLabel = "git submodule update --init --recursive --force";
          try {
            gitFn(worktreeRecord.path, ["submodule", "update", "--init", "--recursive", "--force"]);
            result.steps.push({ command: updateLabel, status: 0 });
          } catch (error) {
            result.steps.push({ command: updateLabel, status: 1 });
            submoduleError = error.message;
          }
          if (!submoduleError) {
            const cleanLabel = "git submodule foreach --recursive --quiet 'git clean -fdx'";
            try {
              gitFn(worktreeRecord.path, ["submodule", "foreach", "--recursive", "--quiet", "git clean -fdx"]);
              result.steps.push({ command: cleanLabel, status: 0 });
            } catch (error) {
              result.steps.push({ command: cleanLabel, status: 1 });
              submoduleError = error.message;
            }
          }
          if (submoduleError) {
            result.ok = false;
            result.step = "submodules";
            result.error = `VERIFY-RANGE-SUBMODULES: ${submoduleError}`;
            receipt.code = 3;
            receipt.reason = result.error;
            break;
          }
        }
      } else {
        try {
          result.assets = prepareFastAssets(root, worktreeRecord.path);
        } catch (error) {
          result.ok = false;
          result.step = "assets";
          result.error = `VERIFY-RANGE-ASSETS: ${error.message}`;
          receipt.code = 3;
          receipt.reason = result.error;
          break;
        }
      }

      if (result.dependencyHash !== installedHash) {
        const args = ["install", "--frozen-lockfile", "--prefer-offline"];
        const { status } = recordRunnerStep(runner, result, "pnpm", args, {
          cwd: worktreeRecord.path,
          env: { ...runEnv, CI: "1" },
          rev,
        });
        if (status !== 0) {
          result.ok = false;
          result.step = "install";
          receipt.code = 1;
          break;
        }
        installedHash = result.dependencyHash;
      }

      if (full) {
        for (const args of [["integrations:build"], ["verify:integrations"]]) {
          const { status, label } = recordRunnerStep(runner, result, "pnpm", args, {
            cwd: worktreeRecord.path,
            env: runEnv,
            rev,
          });
          if (status !== 0) {
            result.ok = false;
            result.step = label;
            receipt.code = 1;
            break;
          }
        }
        if (!result.ok) break;

        let pins;
        try {
          pins = verifySubmodulePins(worktreeRecord.path, fullGitlinks, gitFn);
        } catch (error) {
          result.ok = false;
          result.step = "pins";
          result.error = `VERIFY-RANGE-PINS: ${error.message}`;
          result.steps.push({ command: "git submodule pins", status: 1 });
          receipt.code = 3;
          receipt.reason = result.error;
          break;
        }
        result.pins = pins;
        const mismatched = pins.filter((pin) => !pin.ok);
        result.steps.push({ command: "git submodule pins", status: mismatched.length ? 1 : 0 });
        if (mismatched.length) {
          result.ok = false;
          result.step = "pins";
          result.error = `VERIFY-RANGE-PINS: ${mismatched
            .map((pin) => `${pin.path} expected ${pin.expected} got ${pin.actual ?? "unavailable"}`)
            .join("; ")}`;
          receipt.code = 1;
          break;
        }

        const assetHash = integrationAssetHash(worktreeRecord.path);
        if (!assetHash) {
          result.ok = false;
          result.step = "assets";
          result.error = "VERIFY-RANGE-ASSETS: integration assets missing after integrations:build";
          receipt.code = 1;
          break;
        }
        result.assets = { source: "built-from-commit-gitlinks", sha256: assetHash, verified: true };
      }

      for (const [command, args] of full ? R1_GATES : FAST_GATES) {
        const { status, label } = recordRunnerStep(runner, result, command, args, {
          cwd: worktreeRecord.path,
          env: runEnv,
          rev,
        });
        if (status !== 0) {
          result.ok = false;
          result.step = label;
          receipt.code = 1;
          break;
        }
      }
      if (!result.ok) break;

      const afterGates = worktreeOwnershipError(worktreeRecord);
      if (afterGates) {
        result.ok = false;
        result.step = "ownership";
        result.error = `VERIFY-RANGE-OWNERSHIP: worktree changed during ${rev}: ${afterGates}`;
        receipt.code = 3;
        receipt.reason = result.error;
        break;
      }
      const headAfterGates =
        readWorktreeHead(worktreeRecord) ??
        gitFn(worktreeRecord.path, ["rev-parse", "HEAD"]).trim();
      if (headAfterGates !== rev) {
        result.ok = false;
        result.step = "tracked";
        result.error = `VERIFY-RANGE-DRIFT: worktree HEAD changed from ${rev} to ${headAfterGates}`;
        receipt.code = 1;
        break;
      }
      const status = trackedStatus(worktreeRecord.path, gitFn);
      result.steps.push({
        command: "git status --porcelain --untracked-files=no --ignore-submodules=all",
        status: status.ok && !status.changes ? 0 : 1,
      });
      if (!status.ok) {
        result.ok = false;
        result.step = "status";
        result.error = `VERIFY-RANGE-STATUS: ${status.error}`;
        receipt.code = 3;
        receipt.reason = result.error;
        break;
      }
      result.trackedChanges = status.changes;
      if (status.changes) {
        result.ok = false;
        result.step = "tracked";
        result.error = `VERIFY-RANGE-DRIFT: tracked files changed after gates: ${status.changes}`;
        receipt.code = 1;
        break;
      }
      if (now() - started > budgetMinutes * 60_000) {
        receipt.code = 3;
        receipt.reason = `VERIFY-RANGE-BUDGET: exceeded --budget-minutes ${budgetMinutes}`;
        break;
      }
    }
  } catch (error) {
    receipt.code = 3;
    receipt.reason = error?.message?.startsWith("VERIFY-RANGE-")
      ? error.message
      : `VERIFY-RANGE-INCONCLUSIVE: ${error.message}`;
  } finally {
    if (!keep) {
      const cleanup = [];
      if (profileRecord) cleanup.push(cleanupProfile(profileRecord));
      if (worktreeRecord) cleanup.push(cleanupWorktree(root, worktreeRecord, gitFn));
      receipt.cleanup = cleanup;
    }
  }
  return finalize(receipt, root, now);
}

export function parseRange(range) {
  if (typeof range !== "string" || !range || range.includes("...")) return null;
  const parts = range.split("..");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { base: parts[0], head: parts[1] };
}

export function main(argv = process.argv.slice(2), options = {}) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/verifyCommitRange.mjs --range <base>..<head> [--fast|--full] " +
        "[--max-commits N] [--budget-minutes N] [--keep] [--worktree <dir>] [--profile <dir>]\n",
    );
    return 0;
  }
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  if (argv.includes("--jobs") && option("--jobs") !== "1") {
    process.stderr.write("VERIFY-RANGE-JOBS: --jobs > 1 is not supported\n");
    return 2;
  }
  const parsedRange = parseRange(option("--range"));
  if (!parsedRange) {
    process.stderr.write(
      "VERIFY-RANGE-ARGS: --range must be <base>..<head> without ... or extra .. segments\n",
    );
    return 2;
  }
  const { base, head } = parsedRange;
  const result = verifyCommitRange({
    ...options,
    base,
    head,
    maxCommits: Number(option("--max-commits") ?? options.maxCommits ?? 50),
    budgetMinutes: Number(option("--budget-minutes") ?? options.budgetMinutes ?? 60),
    keep: argv.includes("--keep"),
    full: argv.includes("--full") || options.full === true,
    worktree: option("--worktree") ? path.resolve(option("--worktree")) : options.worktree,
    profile: option("--profile") ? path.resolve(option("--profile")) : options.profile,
  });
  if (result.errors?.length) for (const error of result.errors) process.stderr.write(`${error}\n`);
  if (result.code === 0) {
    const mode = result.receipt?.mode === "full" ? "full" : "fast preflight";
    process.stdout.write(
      `verify:commit-range passed (${result.receipt?.results.length ?? 0} commits, ${mode})\n`,
    );
  }
  return result.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
