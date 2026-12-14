import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { wipCommitShas, wipViolation } from "./auditHooks.mjs";
import { cleanGitEnv } from "./lib/hookPaths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ZERO = /^0+$/;

function gitResult(repoRoot, args) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: cleanGitEnv(),
  });
  return {
    status: result.error ? null : result.status,
    stdout: (result.stdout || "").trim(),
    stderr: (result.stderr || "").trim(),
  };
}

function resolveCommit(repoRoot, rev) {
  const result = gitResult(repoRoot, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${rev}^{commit}`,
  ]);
  return result.status === 0 && result.stdout ? result.stdout : null;
}

function isNonCommitObject(repoRoot, rev) {
  const type = gitResult(repoRoot, ["cat-file", "-t", rev]);
  if (type.status !== 0) return false;
  if (type.stdout === "blob" || type.stdout === "tree") return true;
  if (type.stdout !== "tag") return false;
  const peeled = gitResult(repoRoot, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${rev}^{}`,
  ]);
  if (peeled.status !== 0 || !peeled.stdout) return false;
  const peeledType = gitResult(repoRoot, ["cat-file", "-t", peeled.stdout]);
  return (
    peeledType.status === 0 &&
    (peeledType.stdout === "blob" || peeledType.stdout === "tree")
  );
}

function isAncestor(repoRoot, ancestor, descendant) {
  return (
    gitResult(repoRoot, [
      "merge-base",
      "--is-ancestor",
      ancestor,
      descendant,
    ]).status === 0
  );
}

/**
 * Refuse every shared WIP commit that a ref would newly introduce to the
 * remote. For new branches and tags there is no remote base, so all reachable
 * ancestors count; annotated tag objects are peeled to their target commit.
 */
export function wipViolations(input, repoRoot = root) {
  const violations = [];
  const seen = new Set();
  const add = (violation) => {
    if (!violation || seen.has(violation)) return;
    seen.add(violation);
    violations.push(violation);
  };
  const refs = [];

  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) {
      add("PREPUSH: invalid reference record");
      continue;
    }
    refs.push({
      localRef: fields[0],
      localSha: fields[1],
      remoteRef: fields[2],
      remoteSha: fields[3],
    });
  }

  let wipShas;
  try {
    wipShas = wipCommitShas(repoRoot);
  } catch (error) {
    add(`PREPUSH-WIP: cannot read shared WIP records: ${error.message}`);
    return violations;
  }
  const hasWip = wipShas.length > 0;

  for (const ref of refs) {
    if (ref.localRef === "(delete)" || ZERO.test(ref.localSha)) continue;

    const localCommit = resolveCommit(repoRoot, ref.localSha);
    if (!localCommit) {
      if (isNonCommitObject(repoRoot, ref.localSha)) continue;
      add(
        `PREPUSH-WIP: cannot resolve ${ref.localRef} ${ref.localSha} to a commit`,
      );
      continue;
    }
    if (!hasWip) continue;

    let remoteCommit = null;
    if (!ZERO.test(ref.remoteSha)) {
      remoteCommit = resolveCommit(repoRoot, ref.remoteSha);
      if (!remoteCommit && !isNonCommitObject(repoRoot, ref.remoteSha)) {
        add(
          `PREPUSH-WIP: cannot resolve remote ${ref.remoteRef} ${ref.remoteSha} to determine new history`,
        );
        continue;
      }
    }

    for (const sha of wipShas) {
      if (!isAncestor(repoRoot, sha, localCommit)) continue;
      if (remoteCommit && isAncestor(repoRoot, sha, remoteCommit)) continue;
      add(wipViolation(repoRoot, sha));
    }
  }

  return violations;
}

export function releaseTagForPush(input, version) {
  let releaseTag;
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4)
      throw new Error("Invalid pre-push reference record");
    const [localRef, localSha, remoteRef] = fields;
    if (
      localRef === "(delete)" ||
      ZERO.test(localSha) ||
      !remoteRef.startsWith("refs/tags/v")
    )
      continue;
    const tag = remoteRef.slice("refs/tags/".length);
    if (tag !== `v${version}`)
      throw new Error(
        `Release tag ${tag} does not match package version ${version}`,
      );
    releaseTag = tag;
  }
  return releaseTag;
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const wip = wipViolations(input, root);
  if (wip.length) {
    for (const violation of wip) process.stderr.write(`${violation}\n`);
    process.exitCode = 1;
    return;
  }
  const { version } = JSON.parse(
    await readFile(path.join(root, "package.json"), "utf8"),
  );
  const tag = releaseTagForPush(input, version);
  if (!tag) return;
  process.stdout.write(`Testing release tag ${tag} before push.\n`);
  const result = spawnSync("pnpm test:release", {
    cwd: root,
    env: cleanGitEnv({ ...process.env, BANYAN_RELEASE_TAG: tag }),
    stdio: "inherit",
    shell: true,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
