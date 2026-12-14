/**
 * Shared Git helpers for the commit-message and release-line gates.
 *
 * Both consumers must validate the same set of added commits: `git rev-list
 * --reverse base..head`. On a pull request whose base branch advanced past the
 * fork point, `--ancestry-path` would drop every commit because no ancestry
 * chain runs from the base tip to the head; plain `base..head` is the set of
 * commits reachable from head but not from base, which is exactly what the
 * pull request adds.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function git(args, root = ROOT) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const stderr = typeof error.stderr === "string" ? error.stderr.trim() : "";
    const failure = new Error(stderr || error.message);
    failure.status = error.status ?? null;
    failure.code = error.code;
    failure.stdout = error.stdout;
    failure.stderr = error.stderr;
    throw failure;
  }
}

export function parseRange(range) {
  if (typeof range !== "string") throw new Error(`invalid range: ${range}`);
  const separator = range.indexOf("..");
  if (
    separator <= 0 ||
    separator !== range.lastIndexOf("..") ||
    separator + 2 >= range.length ||
    range.slice(separator, separator + 3) === "..."
  ) {
    throw new Error(`invalid range: ${range}`);
  }
  return { base: range.slice(0, separator), head: range.slice(separator + 2) };
}

export function commitsInRange(range, root = ROOT) {
  const { base, head } = parseRange(range);
  const commits = git(["rev-list", "--reverse", `${base}..${head}`], root)
    .split("\n")
    .filter(Boolean);
  if (commits.length === 0) {
    throw new Error(`RANGE-EMPTY: ${range} adds no commits`);
  }
  return commits;
}

/**
 * Parse `git diff --name-status -z` output into every touched path.
 * Renames/copies contribute both the old and the new path, and deletions are
 * kept, so callers see the real paths that existed at that revision.
 */
export function parseNameStatus(output) {
  const tokens = output.split("\0");
  if (tokens.length > 0 && tokens[tokens.length - 1] === "") tokens.pop();
  const paths = [];
  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index++];
    if (!status) continue;
    if (status[0] === "R" || status[0] === "C") {
      const from = tokens[index++];
      const to = tokens[index++];
      if (from) paths.push(from);
      if (to) paths.push(to);
    } else {
      const file = tokens[index++];
      if (file) paths.push(file);
    }
  }
  return [...new Set(paths)];
}

export function changedPaths(rev, root = ROOT) {
  const output = git(
    [
      "diff-tree",
      "--root",
      "-m",
      "--no-commit-id",
      "-r",
      "--name-status",
      "-M",
      "-z",
      rev,
    ],
    root,
  );
  return parseNameStatus(output);
}

export function stagedChangedPaths(root = ROOT) {
  const output = git(
    ["diff", "--cached", "--name-status", "-M", "-z", "--no-ext-diff"],
    root,
  );
  return parseNameStatus(output);
}

export function readJsonAtRevision(rev, file, root = ROOT) {
  try {
    return JSON.parse(git(["show", `${rev}:${file}`], root));
  } catch {
    return null;
  }
}

export function packageVersionAt(rev, root = ROOT) {
  const pkg = readJsonAtRevision(rev, "package.json", root);
  return typeof pkg?.version === "string" ? pkg.version : null;
}

export function stagedPackageVersion(root = ROOT) {
  for (const spec of [":package.json", "HEAD:package.json"]) {
    try {
      const pkg = JSON.parse(git(["show", spec], root));
      if (typeof pkg?.version === "string") return pkg.version;
    } catch {
      // try the next source
    }
  }
  return null;
}

export function isAncestor(ancestor, descendant, root = ROOT) {
  try {
    git(["merge-base", "--is-ancestor", ancestor, descendant], root);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}
