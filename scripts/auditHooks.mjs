#!/usr/bin/env node
/**
 * Local hook audit (D4).
 *
 * Pending pre-commit evidence is checkout-local under the worktree Git dir,
 * while committed WIP records (keyed by commit SHA), authorizations and the
 * audit log live in the shared common Git dir. Hooks append the audit entry
 * before consuming pending markers so an audit failure cannot erase evidence.
 * Commit entries record `evidenceScope: "tree"`: markers prove staged tree
 * content, not that the same process invoked pre-commit and post-commit.
 *
 * The audit is non-blocking for history operations; pre-push reads the shared
 * WIP records, not this log.
 *
 * Usage:
 *   node scripts/auditHooks.mjs post-commit
 *   node scripts/auditHooks.mjs post-rewrite   (rewrite pairs on stdin)
 *   node scripts/auditHooks.mjs report [--json]
 *   node scripts/auditHooks.mjs clean [--older-than-hours 24]
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkoutBanyanDir,
  cleanGitEnv,
  commonBanyanDir,
} from "./lib/hookPaths.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: cleanGitEnv(),
  }).trim();
}

function verifiedMarkerPath(root, tree) {
  return path.join(checkoutBanyanDir(root), "markers", `${tree}.json`);
}

function wipTreeMarkerPath(root, tree) {
  return path.join(checkoutBanyanDir(root), "wip", "trees", `${tree}.json`);
}

function wipCommitPath(root, sha) {
  return path.join(commonBanyanDir(root), "wip", "commits", `${sha}.json`);
}

function auditLogPath(root) {
  return path.join(commonBanyanDir(root), "audit.log");
}

function appendAudit(root, entry) {
  mkdirSync(path.dirname(auditLogPath(root)), { recursive: true });
  writeFileSync(auditLogPath(root), `${JSON.stringify(entry)}\n`, {
    flag: "a",
  });
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readJsonEntry(file) {
  if (!existsSync(file)) return { exists: false, value: null };
  return { exists: true, value: readJson(file) };
}

function writeWipCommitRecord(root, { sha, tree, parent, ts, reason }) {
  const file = wipCommitPath(root, sha);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ sha, tree, parent, ts, reason }, null, 2)}\n`,
  );
  return file;
}

function parentOf(root, sha) {
  try {
    return git(root, ["rev-parse", `${sha}^`]);
  } catch {
    return null;
  }
}

export const REQUIRED_GATE_COMMANDS = [
  "npx tsc --noEmit",
  "pnpm lint:check",
  "pnpm test:node",
  "pnpm build",
  "pnpm test --no-watch",
];

function isValidTimestamp(value) {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    Number.isFinite(Date.parse(value))
  );
}

function hasCompleteGates(cmds) {
  if (!Array.isArray(cmds) || cmds.length !== REQUIRED_GATE_COMMANDS.length)
    return false;
  const unique = new Set(cmds);
  return REQUIRED_GATE_COMMANDS.every((command) => unique.has(command));
}

function isValidVerifiedMarker(marker, tree) {
  return Boolean(
    marker &&
      typeof marker === "object" &&
      !Array.isArray(marker) &&
      marker.version === 2 &&
      marker.kind === "verified" &&
      marker.result === "verified" &&
      marker.tree === tree &&
      marker.stagedTree === tree &&
      marker.measuredTree === tree &&
      isValidTimestamp(marker.time) &&
      hasCompleteGates(marker.cmds),
  );
}

function isValidWipTreeMarker(marker, tree) {
  if (!marker || typeof marker !== "object" || Array.isArray(marker))
    return false;
  return marker.tree === undefined || marker.tree === tree;
}

export function auditCommit(
  root = ROOT,
  sha = git(root, ["rev-parse", "HEAD"]),
) {
  const tree = git(root, ["show", "-s", "--format=%T", sha]);
  const branch = (() => {
    try {
      return git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
    } catch {
      return "detached";
    }
  })();
  const verifiedFile = verifiedMarkerPath(root, tree);
  const wipTreeFile = wipTreeMarkerPath(root, tree);
  const verified = readJsonEntry(verifiedFile);
  const wip = readJsonEntry(wipTreeFile);
  const sharedWip = existsSync(wipCommitPath(root, sha));
  const verifiedOk =
    verified.exists && isValidVerifiedMarker(verified.value, tree);

  let precommit = "false";
  let wipReason = null;
  if (verified.exists && wip.exists) {
    wipReason = "conflicting verified and WIP pending markers";
  } else if (verified.exists && sharedWip) {
    wipReason = "verified marker conflicts with an existing WIP commit record";
  } else if (wip.exists) {
    const wipOk = isValidWipTreeMarker(wip.value, tree);
    precommit = wipOk ? "wip" : "false";
    wipReason =
      typeof wip.value?.reason === "string" && wip.value.reason.trim()
        ? wip.value.reason
        : wipOk
          ? "BANYAN_WIP=1"
          : "invalid WIP pending marker";
  } else if (verifiedOk) {
    precommit = "verified";
  }

  const entry = {
    sha,
    tree,
    branch,
    precommit,
    // Marker evidence proves tree content, not which process ran the hook.
    evidenceScope: "tree",
    ...(wipReason && precommit !== "wip" ? { reason: wipReason } : {}),
    ts: new Date().toISOString(),
  };
  // Persist the audit entry first. If this write fails, pending markers stay.
  appendAudit(root, entry);

  if (wipReason) {
    writeWipCommitRecord(root, {
      sha,
      tree,
      parent: parentOf(root, sha),
      ts: wip.value?.ts ?? entry.ts,
      reason: wipReason,
    });
  }

  if (verified.exists) rmSync(verifiedFile, { force: true });
  if (wip.exists) rmSync(wipTreeFile, { force: true });
  return { sha, tree, precommit, evidenceScope: "tree" };
}

export function auditRewrite(root = ROOT, input) {
  const pairs = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [oldSha, newSha] = line.split(/\s+/);
      return { old: oldSha, new: newSha };
    });
  for (const pair of pairs) {
    appendAudit(root, { event: "rewrite", ...pair, ts: new Date().toISOString() });
  }
  return pairs;
}

export function reportAudit(root = ROOT) {
  const file = auditLogPath(root);
  if (!existsSync(file))
    return { total: 0, verified: 0, wip: 0, noVerify: 0, rewrites: 0, entries: [] };
  const entries = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return {
    total: entries.length,
    verified: entries.filter((entry) => entry.precommit === "verified").length,
    wip: entries.filter((entry) => entry.precommit === "wip").length,
    noVerify: entries.filter((entry) => entry.precommit === "false").length,
    rewrites: entries.filter((entry) => entry.event === "rewrite").length,
    entries,
  };
}

export function cleanStaleMarkers(root = ROOT, olderThanHours = 24) {
  const dir = path.join(checkoutBanyanDir(root), "markers");
  if (!existsSync(dir)) return [];
  const cutoff = Date.now() - olderThanHours * 60 * 60 * 1000;
  const removed = [];
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).mtimeMs > cutoff) continue;
    rmSync(file, { force: true });
    removed.push(file);
  }
  return removed;
}

export function wipCommitShas(root = ROOT) {
  const dir = path.join(commonBanyanDir(root), "wip", "commits");
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .filter(Boolean)
      .sort();
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

export function wipMarkerFor(root, sha) {
  const file = wipCommitPath(root, sha);
  if (!existsSync(file)) return null;
  return readJson(file);
}

export function wipViolation(root, sha) {
  const file = wipCommitPath(root, sha);
  if (!existsSync(file)) return null;
  const marker = readJson(file);
  if (!marker || typeof marker !== "object" || Array.isArray(marker))
    return `WIP-STALE: ${sha} WIP record is unreadable or malformed`;
  let tree;
  try {
    tree = git(root, ["show", "-s", "--format=%T", sha]);
  } catch {
    return `WIP-STALE: ${sha} cannot resolve commit tree`;
  }
  if (marker.tree !== tree)
    return `WIP-STALE: ${sha} marker tree ${marker.tree} != commit tree ${tree}`;
  if (marker.sha !== undefined && marker.sha !== sha)
    return `WIP-STALE: ${sha} marker sha ${marker.sha} != commit sha`;
  return `WIP-UNVERIFIED: ${sha} must be rewritten before push`;
}

export async function main(argv = process.argv.slice(2), options = {}) {
  const root = options.root ?? ROOT;
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/auditHooks.mjs post-commit | post-rewrite | report [--json] | clean [--older-than-hours N]\n",
    );
    return 0;
  }
  const mode = argv[0];
  if (mode === "post-commit") {
    auditCommit(root);
    return 0;
  }
  if (mode === "post-rewrite") {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    auditRewrite(root, input);
    return 0;
  }
  if (mode === "report") {
    const report = reportAudit(root);
    if (argv.includes("--json"))
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else {
      process.stdout.write(
        `audit: ${report.total} entries; verified=${report.verified} wip=${report.wip} ` +
          `no-verify=${report.noVerify} rewrites=${report.rewrites}\n`,
      );
    }
    return report.wip > 0 ? 1 : 0;
  }
  if (mode === "clean") {
    const index = argv.indexOf("--older-than-hours");
    const hours = index >= 0 ? Number(argv[index + 1]) : 24;
    const removed = cleanStaleMarkers(root, Number.isFinite(hours) ? hours : 24);
    process.stdout.write(
      `audit: removed ${removed.length} stale marker(s)\n`,
    );
    return 0;
  }
  process.stderr.write(
    "auditHooks: expected post-commit, post-rewrite, report or clean\n",
  );
  return 2;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().then((code) => {
    process.exitCode = code;
  });
}
