#!/usr/bin/env node
/**
 * Pre-push friction and audit (D3).
 *
 * Scope is deliberately honest: a local hook cannot stop `git push --no-verify`,
 * `git tag -f`, `gh`, or GitHub web/API actions. This runner refuses local pushes that look
 * like history/tag destruction unless a recent `.git/banyan/authorizations/*.json` record
 * matches, refuses WIP commits, and keeps ordinary pushes cheap. The real protection for
 * released assets is the server-side release gate.
 *
 * Hook contract: stdin carries `local-ref local-sha remote-ref remote-sha` lines; args are
 * `$1 remote-name` and `$2 remote-url`.
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findAuthorization } from "./authorize.mjs";
import { cleanGitEnv } from "./lib/hookPaths.mjs";
import { releaseTagForPush, wipViolations } from "./runReleasePush.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ZERO = /^0+$/;

export function parsePushRefs(input) {
  const refs = [];
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) throw new Error("PREPUSH: invalid reference record");
    const [localRef, localSha, remoteRef, remoteSha] = fields;
    refs.push({ localRef, localSha, remoteRef, remoteSha });
  }
  return refs;
}

function isAncestor(root, ancestor, descendant) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd: root,
      stdio: "ignore",
      env: cleanGitEnv(),
    });
    return true;
  } catch {
    return false;
  }
}

function requiresAuthorization(ref, root = ROOT) {
  if (ref.localRef === "(delete)" || ZERO.test(ref.localSha)) {
    return { action: "delete-refs", reason: "deleting a remote ref" };
  }
  if (ZERO.test(ref.remoteSha)) return null; // create
  if (ref.remoteRef.startsWith("refs/tags/")) {
    return { action: "tag-move", reason: "moving a remote tag" };
  }
  if (ref.remoteRef.startsWith("refs/heads/")) {
    if (!isAncestor(root, ref.remoteSha, ref.localSha)) {
      return { action: "force-push", reason: "non-fast-forward branch update" };
    }
  }
  return null;
}

export function assessPush({ root = ROOT, input, remoteMap = new Map(), now = Date.now() }) {
  const errors = [];
  const audit = [];
  let refs;
  try {
    refs = parsePushRefs(input);
  } catch (error) {
    return { errors: [error.message], audit };
  }
  for (const ref of refs) {
    const auth = requiresAuthorization(ref, root);
    if (auth) {
      const record = findAuthorization({ root, action: auth.action, ref: ref.remoteRef, now });
      if (!record) {
        errors.push(
          `PREPUSH-AUTHZ: ${auth.action} for ${ref.remoteRef} requires a recent authorization record (${auth.reason}); ` +
            `run pnpm authorize --action ${auth.action} --refs ${ref.remoteRef} --reason ... --user-quote ...`,
        );
      } else {
        audit.push(`PREPUSH-AUDIT: ${auth.action} ${ref.remoteRef} authorized by ${record.id}`);
      }
    }
    if (remoteMap.has(ref.remoteRef)) {
      audit.push(`PREPUSH-REMOTE: ${ref.remoteRef} ${remoteMap.get(ref.remoteRef)} -> ${ref.localSha}`);
    }
  }
  const wip = wipViolations(input, root);
  errors.push(...wip);
  return { errors, audit };
}

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

async function runReleaseTag(root, tag) {
  process.stdout.write(`Testing release tag ${tag} before push.\n`);
  const result = await import("node:child_process").then(({ spawnSync }) =>
    spawnSync("pnpm", ["test:release"], {
      cwd: root,
      env: cleanGitEnv({ ...process.env, BANYAN_RELEASE_TAG: tag }),
      stdio: "inherit",
      shell: true,
    }),
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export async function main(argv = process.argv.slice(2), options = {}) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("Usage: node scripts/runPrePush.mjs <remote-name> <remote-url> (refs on stdin)\n");
    return 0;
  }
  const root = options.root ?? ROOT;
  const remoteUrl = options.remoteUrl ?? argv[1] ?? "origin";
  const input = options.input ?? (await readStdin());
  const refs = (() => {
    try {
      return parsePushRefs(input);
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      return null;
    }
  })();
  if (!refs) return 1;

  // Resolve existing remote refs only when the push record claims a remote sha or a delete;
  // creation-only pushes stay offline and cheap.
  const remoteMap = new Map();
  const needsRemote = refs.some(
    (ref) => ref.localRef === "(delete)" || !ZERO.test(ref.remoteSha),
  );
  if (needsRemote) {
    try {
      const output = execFileSync("git", ["ls-remote", "--refs", remoteUrl], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: cleanGitEnv(),
      });
      for (const line of output.split(/\r?\n/)) {
        const [sha, ref] = line.trim().split(/\s+/);
        if (sha && ref) remoteMap.set(ref, sha);
      }
    } catch (error) {
      process.stderr.write(`PREPUSH-INCONCLUSIVE: cannot read remote ${remoteUrl}: ${error.message}\n`);
      return 1;
    }
  }

  const assessment = assessPush({ root, input, remoteMap });
  if (assessment.errors.length) {
    for (const error of assessment.errors) process.stderr.write(`${error}\n`);
    return 1;
  }
  for (const line of assessment.audit) process.stdout.write(`${line}\n`);

  const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  let releaseTag = null;
  try {
    releaseTag = releaseTagForPush(input, version);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  if (releaseTag) return runReleaseTag(root, releaseTag);
  process.stdout.write("PREPUSH: local scope checks passed\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}
