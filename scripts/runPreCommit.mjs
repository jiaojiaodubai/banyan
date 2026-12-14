#!/usr/bin/env node
/**
 * Fail-closed pre-commit gate (D2/Q16).
 *
 * Default path (no escape env):
 *   prerequisites -> npx tsc --noEmit -> pnpm lint:check -> pnpm test:node ->
 *   pnpm build -> pnpm test --no-watch
 *
 * Gates run against the working tree, while the commit records the index.
 * Therefore the staged tree, unchanged tracked files and non-ignored untracked
 * files are compared before and after the gates. Partial staging, untracked
 * pollution or gate-side rewrites fail closed and never write a verified
 * marker.
 *
 * The only escape is `BANYAN_WIP=1 git commit`: it skips the gates and writes a
 * checkout-local WIP tree marker. post-commit binds it to the new commit SHA
 * in the shared WIP store, and pre-push refuses any newly pushed commit with
 * such a record. `--no-verify` is not preventable locally; post-commit records
 * `precommit:false` instead (D4).
 *
 * Prerequisites (all fail-closed):
 * - Node >= 24 and pnpm 10.24.0 (corepack)
 * - node_modules installed
 * - ZOTERO_PLUGIN_ZOTERO_BIN_PATH set in the environment or in .env
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkoutBanyanDir,
  cleanGitEnv,
  resolveGitDirs,
  samePath,
} from "./lib/hookPaths.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PNPM_VERSION = "10.24.0";
export const GATES = [
  ["npx", ["tsc", "--noEmit"]],
  ["pnpm", ["lint:check"]],
  ["pnpm", ["test:node"]],
  ["pnpm", ["build"]],
  ["pnpm", ["test", "--no-watch"]],
];

export function readEnvFile(root = ROOT) {
  const file = path.join(root, ".env");
  if (!existsSync(file)) return {};
  const values = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    values[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
  return values;
}

export function checkPrerequisites({
  root = ROOT,
  env = process.env,
  nodeVersion = process.version,
} = {}) {
  const errors = [];
  const major = Number.parseInt(
    nodeVersion.replace(/^v/, "").split(".")[0],
    10,
  );
  if (!Number.isFinite(major) || major < 24) {
    errors.push(
      `PRECOMMIT: Node >=24 required (found ${nodeVersion}); fail-closed per R1/Q16`,
    );
  }
  if (!existsSync(path.join(root, "node_modules"))) {
    errors.push(
      "PRECOMMIT: node_modules missing; run pnpm install --frozen-lockfile; fail-closed per R1/Q16",
    );
  }
  const pnpm = spawnSync("pnpm", ["--version"], {
    cwd: root,
    encoding: "utf8",
    env: cleanGitEnv({ ...process.env, ...env }),
  });
  if (pnpm.status !== 0) {
    errors.push(
      `PRECOMMIT: pnpm ${PNPM_VERSION} required (corepack); fail-closed per R1/Q16`,
    );
  } else if (pnpm.stdout.trim() !== PNPM_VERSION) {
    errors.push(
      `PRECOMMIT: pnpm ${PNPM_VERSION} required (found ${pnpm.stdout.trim()}); fail-closed per R1/Q16`,
    );
  }
  const fileEnv = readEnvFile(root);
  const zotero =
    env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH ||
    fileEnv.ZOTERO_PLUGIN_ZOTERO_BIN_PATH ||
    "";
  if (!zotero.trim()) {
    errors.push(
      "PRECOMMIT: Zotero binary not configured (set ZOTERO_PLUGIN_ZOTERO_BIN_PATH); fail-closed per R1/Q16",
    );
  }
  return errors;
}

function resolveHookIndex(root, env) {
  const dirs = resolveGitDirs(root);
  if (!dirs.ok) return { indexFile: null, error: null };
  const raw = env.GIT_INDEX_FILE;
  if (!raw) return { indexFile: null, error: null };
  const requested = path.resolve(root, raw);
  const defaultIndex = path.join(dirs.gitDir, "index");
  const lockIndex = path.join(dirs.gitDir, "index.lock");
  if (samePath(requested, defaultIndex) || samePath(requested, lockIndex)) {
    return { indexFile: requested, error: null };
  }
  return {
    indexFile: null,
    error:
      `PRECOMMIT: refusing non-default GIT_INDEX_FILE ${requested} ` +
      `(expected ${defaultIndex} or ${lockIndex}); next-index/alternate indexes are unsupported; fail-closed per R1/Q16`,
  };
}

function gitEnvForIndex(root, env = process.env) {
  const resolved = resolveHookIndex(root, env);
  if (resolved.error) throw new Error(resolved.error);
  const next = cleanGitEnv({ ...process.env, ...env });
  if (resolved.indexFile) next.GIT_INDEX_FILE = resolved.indexFile;
  return next;
}

function gitTextWithEnv(root, args, gitEnv) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      result.stderr.trim() ||
        `git ${args.join(" ")} failed with status ${result.status}`,
    );
  }
  return result.stdout;
}

function gitTreeForIndexWithEnv(root, gitEnv) {
  const result = spawnSync("git", ["write-tree"], {
    cwd: root,
    encoding: "utf8",
    env: gitEnv,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "git write-tree failed");
  }
  return result.stdout.trim();
}

export function gitTreeForIndex(root = ROOT, env = process.env) {
  return gitTreeForIndexWithEnv(root, gitEnvForIndex(root, env));
}

function readHead(root, env = process.env) {
  const result = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: cleanGitEnv({ ...process.env, ...env }),
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

function splitNul(text) {
  return text.split("\0").filter(Boolean);
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function pendingMarkerPaths(root = ROOT, tree = "") {
  const dir = checkoutBanyanDir(root);
  return {
    verified: path.join(dir, "markers", `${tree}.json`),
    wip: path.join(dir, "wip", "trees", `${tree}.json`),
  };
}

export function clearPendingMarkers({ root = ROOT, tree }) {
  const paths = pendingMarkerPaths(root, tree);
  const removed = [];
  for (const file of [paths.verified, paths.wip]) {
    if (!existsSync(file)) continue;
    rmSync(file, { force: true });
    removed.push(file);
  }
  return removed;
}

export function inspectCommitInputs(root = ROOT, env = process.env) {
  const gitEnv = gitEnvForIndex(root, env);
  const tree = gitTreeForIndexWithEnv(root, gitEnv);
  const unstaged = splitNul(
    gitTextWithEnv(root, ["diff", "--no-ext-diff", "--name-only", "-z"], gitEnv),
  );
  const untracked = splitNul(
    gitTextWithEnv(
      root,
      ["ls-files", "--others", "--exclude-standard", "-z"],
      gitEnv,
    ),
  );
  return { tree, unstaged, untracked, head: readHead(root, env) };
}

function describeFiles(files) {
  const shown = files.slice(0, 5).join(", ");
  return files.length > 5 ? `${shown}, ... (+${files.length - 5})` : shown;
}

function stagedInputErrors(input) {
  const errors = [];
  if (input.unstaged.length) {
    errors.push(
      `partially staged changes detected (working tree differs from index): ${describeFiles(input.unstaged)}`,
    );
  }
  if (input.untracked.length) {
    errors.push(
      `untracked files present (not part of the staged input): ${describeFiles(input.untracked)}`,
    );
  }
  return errors;
}

export function compareCommitInputs(root = ROOT, before, env = process.env) {
  const after = inspectCommitInputs(root, env);
  const errors = [];
  if (after.tree !== before.tree) {
    errors.push(
      `staged index changed during gates (${before.tree} -> ${after.tree})`,
    );
  }
  if (after.head !== before.head) {
    errors.push(
      `HEAD changed during gates (${before.head || "unborn"} -> ${after.head || "unborn"})`,
    );
  }
  if (after.unstaged.length) {
    errors.push(
      `gates modified tracked working-tree files: ${describeFiles(after.unstaged)}`,
    );
  }
  if (after.untracked.length) {
    errors.push(
      `gates left untracked files: ${describeFiles(after.untracked)}`,
    );
  }
  return { after, errors };
}

export function writeWipMarker({
  root = ROOT,
  tree,
  reason = "BANYAN_WIP=1",
}) {
  const paths = pendingMarkerPaths(root, tree);
  rmSync(paths.verified, { force: true });
  writeJson(paths.wip, {
    version: 2,
    kind: "wip",
    tree,
    ts: new Date().toISOString(),
    reason,
  });
  return paths.wip;
}

export function writeVerifiedMarker({
  root = ROOT,
  tree,
  commands,
  stagedTree = tree,
  measuredTree = tree,
}) {
  if (stagedTree !== tree || measuredTree !== tree) {
    throw new Error(
      `PRECOMMIT: refusing verified marker for mismatched trees (staged ${stagedTree}, measured ${measuredTree}, index ${tree})`,
    );
  }
  const paths = pendingMarkerPaths(root, tree);
  rmSync(paths.wip, { force: true });
  writeJson(paths.verified, {
    version: 2,
    kind: "verified",
    tree,
    stagedTree,
    measuredTree,
    time: new Date().toISOString(),
    result: "verified",
    cmds: commands,
  });
  return paths.verified;
}

function runGate(command, args, root, env = process.env) {
  process.stdout.write(`\n[precommit] ${command} ${args.join(" ")}\n`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: true,
    env,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function main(argv = process.argv.slice(2), options = {}) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/runPreCommit.mjs\n" +
        "  BANYAN_WIP=1 (optionally BANYAN_WIP_REASON=...) writes a local WIP marker instead of running gates.\n",
    );
    return 0;
  }
  const root = options.root ?? ROOT;
  const env = options.env ?? process.env;

  const indexCheck = resolveHookIndex(root, env);
  if (indexCheck.error) {
    process.stderr.write(`${indexCheck.error}\n`);
    return 1;
  }

  let before;
  try {
    before = inspectCommitInputs(root, env);
    // Any in-flight evidence for this tree belongs to an earlier attempt.
    clearPendingMarkers({ root, tree: before.tree });
  } catch (error) {
    process.stderr.write(
      `PRECOMMIT: unable to inspect staged input: ${error.message}; fail-closed per R1/Q16\n`,
    );
    return 1;
  }

  const prerequisiteCheck = options.checkPrerequisites ?? checkPrerequisites;
  const errors = prerequisiteCheck({
    root,
    env,
    nodeVersion: options.nodeVersion,
  });
  if (errors.length) {
    for (const error of errors) process.stderr.write(`${error}\n`);
    return 1;
  }

  if (env.BANYAN_WIP === "1") {
    const marker = writeWipMarker({
      root,
      tree: before.tree,
      reason: env.BANYAN_WIP_REASON || "BANYAN_WIP=1",
    });
    const display = path.relative(root, marker).split(path.sep).join("/");
    process.stderr.write(
      `PRECOMMIT-WIP: wrote ${display}; this commit must be rewritten before push\n`,
    );
    return 0;
  }

  const inputErrors = stagedInputErrors(before);
  if (inputErrors.length) {
    for (const error of inputErrors)
      process.stderr.write(`PRECOMMIT: ${error}; fail-closed per R1/Q16\n`);
    return 1;
  }

  const gates = options.gates ?? GATES;
  // Independent test/gate processes must not inherit this checkout's Git env.
  const gateEnv = cleanGitEnv(
    options.env ? { ...process.env, ...env } : process.env,
  );
  const executeGate =
    options.runGate ?? ((command, args) => runGate(command, args, root, gateEnv));
  const commands = [];
  for (const [command, args] of gates) {
    const label = [command, ...args].join(" ");
    commands.push(label);
    let status;
    try {
      status = executeGate(command, args, root, gateEnv);
    } catch (error) {
      process.stderr.write(
        `PRECOMMIT: gate failed to run: ${label}: ${error.message}; fail-closed per R1/Q16\n`,
      );
      return 1;
    }
    if (status !== 0) {
      process.stderr.write(
        `PRECOMMIT: gate failed: ${label}; fail-closed per R1/Q16\n`,
      );
      return 1;
    }
  }

  let comparison;
  try {
    comparison = compareCommitInputs(root, before, env);
  } catch (error) {
    process.stderr.write(
      `PRECOMMIT: unable to verify gate inputs: ${error.message}; no verified marker written\n`,
    );
    return 1;
  }
  if (comparison.errors.length) {
    for (const error of comparison.errors) {
      process.stderr.write(
        `PRECOMMIT: ${error}; no verified marker written\n`,
      );
    }
    return 1;
  }

  writeVerifiedMarker({
    root,
    tree: before.tree,
    stagedTree: before.tree,
    measuredTree: comparison.after.tree,
    commands,
  });
  process.stdout.write(
    `\n[precommit] all gates passed; wrote marker for tree ${before.tree}\n`,
  );
  return 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
