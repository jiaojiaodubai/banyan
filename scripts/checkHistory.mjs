#!/usr/bin/env node
/**
 * History linter (C5).
 *
 * Two modes, deliberately separate:
 * - `--mode release-line --range <base>..<head>` is a gate: fixup!/squash! commits,
 *   non-release commits touching CHANGELOG.md, and more than one release commit in the
 *   range are rejected. The commits checked are the Git additions `base..head` shared
 *   with the commit-message gate, so a pull request fork still sees all added commits.
 * - `--mode all-refs [--report]` audits every ref (agent checkpoints, backups, rewrite
 *   leftovers). It is a report, not a release-line fact, and never gates the release line.
 *
 * Usage:
 *   node scripts/checkHistory.mjs --mode release-line --range v0.6.0-beta.2..HEAD
 *   node scripts/checkHistory.mjs --mode all-refs --report
 *   node scripts/checkHistory.mjs --rev <sha>
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROOT,
  changedPaths,
  commitsInRange,
  git,
} from "./lib/commitRange.mjs";

const RELEASE = /^chore\(publish\): release /;
const FIXUP = /^(?:fixup!|squash!)/;

export function subjectOf(rev, root = ROOT) {
  return git(["show", "-s", "--format=%s", rev], root).trimEnd();
}

export function changedFiles(rev, root = ROOT) {
  return changedPaths(rev, root);
}

export function releaseLineRevs(range, root = ROOT) {
  return commitsInRange(range, root);
}

export function inspect(revs, root = ROOT) {
  const violations = [];
  const releases = [];
  for (const rev of revs) {
    const subject = subjectOf(rev, root);
    if (FIXUP.test(subject)) {
      violations.push(`HI-1: fixup!/squash! commit in release line: ${rev} ${subject}`);
      continue;
    }
    if (RELEASE.test(subject)) {
      releases.push({ rev, subject });
      continue;
    }
    if (changedFiles(rev, root).includes("CHANGELOG.md")) {
      violations.push(`HI-2: non-release commit modifies CHANGELOG.md: ${rev} ${subject}`);
    }
  }
  if (releases.length > 1) {
    violations.push(
      `HI-3: more than one release commit in range: ${releases.map((release) => release.rev).join(",")}`,
    );
  }
  return { violations, releases, checked: revs.length };
}

export function allRefsRevs(root = ROOT) {
  return git(["rev-list", "--all"], root).split("\n").filter(Boolean);
}

export function inspectAllRefs(revs, root = ROOT) {
  const violations = [];
  const fixups = [];
  const changelogOverreach = [];
  for (const rev of revs) {
    const subject = subjectOf(rev, root);
    if (FIXUP.test(subject)) {
      fixups.push(`HI-1: fixup!/squash! commit (all-refs): ${rev} ${subject}`);
      continue;
    }
    if (RELEASE.test(subject)) continue;
    if (changedFiles(rev, root).includes("CHANGELOG.md")) {
      changelogOverreach.push(
        `HI-2: non-release commit modifies CHANGELOG.md (all-refs): ${rev} ${subject}`,
      );
    }
  }
  violations.push(...fixups, ...changelogOverreach);
  return { violations, fixups, changelogOverreach, checked: revs.length };
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/checkHistory.mjs --mode release-line --range <base>..<head>\n" +
        "       node scripts/checkHistory.mjs --mode all-refs [--report] [--revs <sha,...>]\n" +
        "       node scripts/checkHistory.mjs --rev <sha>\n" +
        "       [--root <dir>] [--json]\n",
    );
    return 0;
  }
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const report = argv.includes("--report");
  const json = argv.includes("--json");
  const mode = option("--mode") ?? "release-line";
  const root = option("--root") ? path.resolve(option("--root")) : ROOT;

  let result;
  try {
    if (option("--rev")) {
      const rev = option("--rev");
      const subject = subjectOf(rev, root);
      result = {
        violations: FIXUP.test(subject) ? [`HI-1: fixup!/squash! commit: ${rev} ${subject}`] : [],
        checked: 1,
      };
    } else if (mode === "release-line") {
      const range = option("--range");
      if (!range) {
        process.stderr.write("check:history: --range is required in release-line mode\n");
        return 2;
      }
      result = inspect(releaseLineRevs(range, root), root);
    } else if (mode === "all-refs") {
      const revs = option("--revs")
        ? option("--revs").split(",").map((rev) => rev.trim()).filter(Boolean)
        : allRefsRevs(root);
      result = inspectAllRefs(revs, root);
    } else {
      process.stderr.write(`check:history: unknown mode "${mode}"\n`);
      return 2;
    }
  } catch (error) {
    process.stderr.write(`check:history: ${error.message}\n`);
    return 2;
  }

  const violations = result.violations ?? [];
  const checked = result.checked ?? 0;
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ ok: violations.length === 0, checked, violations }, null, 2)}\n`,
    );
  } else if (violations.length > 0) {
    for (const violation of violations) process.stderr.write(`${violation}\n`);
    if (report) {
      process.stdout.write(
        `check:history: ${violations.length} finding(s); report only (checked ${checked} commits)\n`,
      );
    } else {
      process.stdout.write(`check:history failed (${checked} commits)\n`);
    }
  } else {
    process.stdout.write(`check:history passed (${checked} commits)\n`);
  }
  return violations.length > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
