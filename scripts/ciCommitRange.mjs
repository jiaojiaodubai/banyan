#!/usr/bin/env node
/**
 * Resolve the commit range a CI run must verify (E1).
 *
 * One implementation for local tests and CI:
 * - push with a non-zero `before` -> before..after (ancestry must be verifiable
 *   in the local repository; an unknown base or head is rejected, never emitted)
 * - push with `forced: true` -> mode rewrite (automatic range checks are skipped
 *   with a visible notice; a maintainer must dispatch with an explicit base)
 * - push with zero `before` -> fail closed, a human must dispatch with --base
 * - pull_request -> base.sha..head.sha
 * - workflow_dispatch -> inputs.base..HEAD (explicit single-SHA base required)
 * Never falls back to HEAD~1: an unknown range is red, not a weak pass.
 *
 * Usage:
 *   node scripts/ciCommitRange.mjs --github-output
 *   node scripts/ciCommitRange.mjs --json
 *   node scripts/ciCommitRange.mjs --root <repo>
 */
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isAncestor } from "./lib/commitRange.mjs";

const ZERO = /^0+$/;
const SINGLE_SHA = /^[0-9a-f]{7,64}$/i;

export function resolveCommitRange({ eventName, payload = {}, dispatchBase = "" } = {}) {
  if (eventName === "push") {
    const before = payload.before ?? "";
    const after = payload.after ?? payload.head_commit?.id ?? "";
    if (!before || ZERO.test(before)) {
      return {
        ok: false,
        reason:
          "CI-RANGE-ZERO-BEFORE: new branch/ref push has no base; run workflow_dispatch with base=<sha>",
      };
    }
    if (!after || ZERO.test(after)) {
      return { ok: false, reason: "CI-RANGE-NO-HEAD: push payload has no after sha" };
    }
    if (before === after) return { ok: false, reason: "CI-RANGE-NOOP: push did not move the ref" };
    if (payload.forced === true) {
      return { ok: true, mode: "rewrite", base: before, head: after, range: "" };
    }
    return { ok: true, mode: "push", base: before, head: after, range: `${before}..${after}` };
  }
  if (eventName === "pull_request") {
    const base = payload.pull_request?.base?.sha;
    const head = payload.pull_request?.head?.sha;
    if (!base || !head) return { ok: false, reason: "CI-RANGE-PR: pull_request base/head sha missing" };
    return { ok: true, mode: "pr", base, head, range: `${base}..${head}` };
  }
  if (eventName === "workflow_dispatch") {
    const base = dispatchBase || payload.inputs?.base || "";
    const head = payload.inputs?.head || payload.sha || "HEAD";
    if (!base) {
      return { ok: false, reason: "CI-RANGE-DISPATCH: workflow_dispatch requires a base sha" };
    }
    if (!SINGLE_SHA.test(base)) {
      return {
        ok: false,
        reason: `CI-RANGE-DISPATCH-BASE: base must be a single SHA (got ${JSON.stringify(base)})`,
      };
    }
    return { ok: true, mode: "dispatch", base, head, range: `${base}..${head}` };
  }
  return { ok: false, reason: `CI-RANGE-EVENT: unsupported event ${eventName || "(missing)"}` };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/ciCommitRange.mjs [--github-output] [--json] [--root <dir>]\n",
    );
    return 0;
  }
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const root = option("--root") ? path.resolve(option("--root")) : process.cwd();
  const eventName = env.GITHUB_EVENT_NAME || "";
  let payload = {};
  try {
    payload = env.GITHUB_EVENT_PATH
      ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"))
      : {};
  } catch (error) {
    process.stderr.write(`CI-RANGE-EVENT: cannot read event payload: ${error.message}\n`);
    return 1;
  }
  const result = resolveCommitRange({ eventName, payload });
  if (!result.ok) {
    process.stderr.write(`${result.reason}\n`);
    return 1;
  }
  if (result.mode === "push") {
    let ancestry;
    try {
      ancestry = isAncestor(result.base, result.head, root);
    } catch (error) {
      process.stderr.write(
        `CI-RANGE-UNVERIFIABLE: cannot verify push range ${result.range}: ${error.message}\n`,
      );
      return 1;
    }
    if (!ancestry) {
      process.stderr.write(
        `CI-RANGE-NOT-ANCESTOR: push base ${result.base} is not an ancestor of head ${result.head}\n`,
      );
      return 1;
    }
  }
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else if (argv.includes("--github-output")) {
    const output = env.GITHUB_OUTPUT;
    const lines = `mode=${result.mode}\nbase=${result.base}\nhead=${result.head}\nrange=${result.range}\n`;
    if (output) appendFileSync(output, lines);
    else process.stdout.write(lines);
  } else {
    process.stdout.write(`${result.range}\n`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
