import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";

const REPO_ENV_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
];

// Child tests and repo-local queries must not inherit a parent checkout's Git
// environment (notably GIT_DIR/GIT_INDEX_FILE).
export function cleanGitEnv(env = process.env) {
  const next = { ...env };
  for (const key of REPO_ENV_KEYS) delete next[key];
  return next;
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: cleanGitEnv(),
  }).trim();
}

const gitDirsCache = new Map();

/**
 * Resolve the checkout-local Git directory and the shared common directory.
 * Linked worktrees have a `.git` file, so never join paths under `<root>/.git`.
 * Non-Git directories (used by isolated authorization tests) fall back to `<root>/.git`.
 */
export function resolveGitDirs(root) {
  const resolved = path.resolve(root);
  const cached = gitDirsCache.get(resolved);
  if (cached) return cached;
  try {
    const gitDir = git(resolved, ["rev-parse", "--absolute-git-dir"]);
    const commonRaw = git(resolved, ["rev-parse", "--git-common-dir"]);
    const commonDir = path.isAbsolute(commonRaw)
      ? commonRaw
      : path.resolve(resolved, commonRaw);
    const result = {
      root: resolved,
      gitDir: path.normalize(gitDir),
      commonDir: path.normalize(commonDir),
      ok: true,
    };
    gitDirsCache.set(resolved, result);
    return result;
  } catch {
    const fallback = path.join(resolved, ".git");
    return { root: resolved, gitDir: fallback, commonDir: fallback, ok: false };
  }
}

export function checkoutBanyanDir(root) {
  return path.join(resolveGitDirs(root).gitDir, "banyan");
}

export function commonBanyanDir(root) {
  return path.join(resolveGitDirs(root).commonDir, "banyan");
}

export function configuredHooksPath(root) {
  try {
    return git(root, ["config", "--get", "core.hooksPath"]);
  } catch {
    return "";
  }
}

export function resolveHooksDir(root) {
  const raw = git(root, ["rev-parse", "--git-path", "hooks"]);
  if (!raw) throw new Error("git rev-parse --git-path hooks returned no path");
  return path.resolve(path.resolve(root), raw);
}


export function samePath(a, b) {
  const normalize = (value) => {
    let actual = path.resolve(value);
    try {
      actual = realpathSync.native(actual);
    } catch {
      // The path may not exist yet; lexical comparison is still useful.
    }
    return process.platform === "win32" ? actual.toLowerCase() : actual;
  };
  return normalize(a) === normalize(b);
}
