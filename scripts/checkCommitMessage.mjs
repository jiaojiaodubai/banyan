#!/usr/bin/env node
/**
 * Commit-message linter for the Banyan rule registry (CM-1..CM-9).
 *
 * Modes:
 *   --file <path>            validate one commit message (used by .githooks/commit-msg)
 *   --revs <sha,...>         validate existing commit messages
 *   --range <base>..<head>   validate every commit added by base..head
 *
 * Optional:
 *   --staged                 enforce CM-9 against the index (hook mode)
 *   --staged-files <path>    test helper: newline-separated staged paths
 *   --root <dir>             repository root (defaults to this checkout)
 *   --package-version <v>    override the current version
 *   --report                 print every violation instead of stopping at the first
 *   --json                   machine-readable result
 *
 * CM-9: commits that touch src/** or addon/** must end their body with a
 * verification section containing at least one `- ` evidence line, or
 * `Verification: n/a -- <reason>`. Git strips `#` comments from editor input,
 * so a plain `Verification` heading and the legacy `## Verification` heading
 * are both accepted. Release and revert commits are exempt.
 * Commit-time checks read the index; range checks read changed paths and the
 * package version from each commit SHA, including deletions and renames.
 * fixup!/squash! are always rejected; there is no environment-variable bypass.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROOT,
  changedPaths,
  commitsInRange,
  git,
  packageVersionAt,
  stagedChangedPaths,
  stagedPackageVersion,
} from "./lib/commitRange.mjs";

const TYPES = new Set([
  "feat",
  "add",
  "fix",
  "change",
  "remove",
  "perf",
  "refactor",
  "docs",
  "build",
  "test",
  "ci",
  "style",
  "chore",
  "revert",
]);
const SUBJECT_LIMIT = 72;
const BODY_LIMIT = 72;
const RELEASE = /^chore\(publish\): release v/;
const MERGE = /^Merge /;
const REVERT = /^Revert |^revert:/;
const AGENT_ATTRIBUTION =
  /^(?:- )?(?:Co-authored-by|Signed-off-by|Generated with|Assisted-by):.*(?:Claude|GPT|Codex|Copilot|OpenAI|Anthropic|DeepSeek|\bAI\b)|🤖/im;
const FIXUP = /^(?:fixup!|squash!)/;

// CM-5 only recognises a version positively identified as the Banyan release
// version: a `v`-prefixed semver ("prepare v0.7.0") or the project name
// followed by a semver ("Banyan 0.7.0"). Dependency versions such as
// `pnpm 10.24.0` and `zotero-plugin-toolkit 5.2.0` carry no such context.
// Each occurrence is judged on its own, so a standalone number never inherits
// another match's exemption or offence.
const VERSION_CORE = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
const PLUGIN_VERSION_PATTERNS = [
  new RegExp(String.raw`\bv(${VERSION_CORE})(?!\.\d)\b`, "g"),
  new RegExp(
    String.raw`\bBanyan\b(?:\s+(?:plugin|version|release|to)){0,2}[\s:]+v?(${VERSION_CORE})(?!\.\d)\b`,
    "gi",
  ),
];

// Git's default editor cleanup strips `#` comment lines, which removes the
// legacy `## Verification` heading; a plain `Verification` heading survives.
const VERIFICATION_HEADING = /^(?:## )?Verification(?::\s*n\/a\s+--\s+.+)?$/;
const VERIFICATION_START = /^(?:## )?Verification(?::|$)/;
const VERIFICATION_NA = /^(?:## )?Verification:\s*n\/a\s+--\s+.+$/;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function compareVersions(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease.localeCompare(b.prerelease);
}

function isAllowedType(subject) {
  const match = /^([a-z]+)(?:\([^)]*\))?!?:/.exec(subject);
  return match !== null && TYPES.has(match[1]);
}

function lineIsBullet(line) {
  if (/^\s*$/.test(line)) return true;
  if (line.startsWith("- ")) return true;
  if (/^ {2,}\S/.test(line)) return true;
  // A single URL/token line is allowed so long reference URLs do not need wrapping.
  if (/^\S+$/.test(line) && !/\s/.test(line) && line.length > 40) return true;
  return false;
}

function isScissorsLine(line, commentChar) {
  const rest = line.startsWith(commentChar) ? line.slice(commentChar.length) : line;
  return /^\s*-{8,} >8 -{8,}\s*$/.test(rest);
}

export function parseMessage(message, options = {}) {
  const commentChar = options.commentChar || "#";
  const lines = [];
  for (const raw of message.replace(/\r\n?/g, "\n").split("\n")) {
    if (isScissorsLine(raw, commentChar)) break;
    if (raw.startsWith(commentChar) && !VERIFICATION_HEADING.test(raw.trimEnd())) {
      continue;
    }
    lines.push(raw);
  }
  while (lines.length > 0 && lines[0].trim() === "") lines.shift();
  const subject = (lines[0] ?? "").trimEnd();
  const bodyLines = lines.slice(1);
  const body = bodyLines.join("\n").trim();
  return { subject, bodyLines, body };
}

function verificationSection(bodyLines) {
  const start = bodyLines.findIndex((line) => VERIFICATION_HEADING.test(line.trimEnd()));
  if (start < 0) return { present: false, valid: false };
  if (VERIFICATION_NA.test(bodyLines[start].trimEnd())) {
    return { present: true, valid: true };
  }
  for (const line of bodyLines.slice(start + 1)) {
    const trimmed = line.trimEnd();
    if (/^## /.test(trimmed) || VERIFICATION_START.test(trimmed)) break;
    if (/^- /.test(line)) return { present: true, valid: true };
  }
  return { present: true, valid: false };
}

function isCodePath(file) {
  const normalized = String(file).replace(/\\/g, "/");
  return (
    normalized.startsWith("src/") ||
    (normalized.startsWith("addon/") &&
      !normalized.startsWith("addon/content/integration/"))
  );
}

function futurePluginVersion(message, currentVersion) {
  const current = parseVersion(currentVersion);
  if (!current) return null;
  for (const pattern of PLUGIN_VERSION_PATTERNS) {
    for (const match of message.matchAll(pattern)) {
      const candidate = parseVersion(match[1]);
      if (candidate && compareVersions(candidate, current) > 0) return match[1];
    }
  }
  return null;
}

export function checkMessage(message, options = {}) {
  const { subject, bodyLines, body } = parseMessage(message, options);
  const effectiveMessage = [subject, ...bodyLines].join("\n");
  const currentVersion =
    options.currentVersion ?? readJson(path.join(ROOT, "package.json")).version;
  const violations = [];
  const push = (rule, detail) => violations.push({ rule, message: `${rule}: ${detail}` });

  if (FIXUP.test(subject)) {
    push("CM-6", "fixup!/squash! commits must not be pushed");
    return violations;
  }
  if (MERGE.test(subject) || REVERT.test(subject)) return violations;

  // CM-1: allowed conventional type.
  if (!isAllowedType(subject)) {
    push(
      "CM-1",
      `subject must use an allowed conventional type (${[...TYPES].join("|")})`,
    );
  }

  // CM-2: subject length and a trailing period.
  if (subject.length > SUBJECT_LIMIT) {
    push("CM-2", `subject exceeds ${SUBJECT_LIMIT} characters (${subject.length})`);
  }
  if (subject.endsWith(".")) {
    push("CM-2", "subject must not end with a period");
  }

  // CM-3: body bullets, except release commits (release notes are generated).
  const release = RELEASE.test(subject);
  if (!release) {
    if (!body) {
      push("CM-3", "body is required (bullet lines explaining what changed and why)");
    } else {
      if (bodyLines[0].trim() !== "") {
        push("CM-3", "subject and body must be separated by a blank line");
      }
      let inVerification = false;
      for (const [index, line] of bodyLines.entries()) {
        if (VERIFICATION_START.test(line.trimEnd())) {
          inVerification = true;
          continue;
        }
        // CM-9 owns the verification section; do not apply the bullet rule to it.
        if (inVerification) continue;
        if (line.length > BODY_LIMIT && !/^\S+$/.test(line)) {
          push(
            "CM-3",
            `body line ${index + 2} exceeds ${BODY_LIMIT} characters (${line.length})`,
          );
          break;
        }
        if (!lineIsBullet(line)) {
          push("CM-3", "body must use '- ' bullet lines (continuation lines indent by 2)");
          break;
        }
      }
    }
  }

  // CM-4: no agent attribution.
  if (AGENT_ATTRIBUTION.test(effectiveMessage)) {
    push("CM-4", "agent attribution is forbidden");
  }

  // CM-5: do not predict a future plugin version (release commits are exempt).
  if (!release) {
    const future = futurePluginVersion(effectiveMessage, currentVersion);
    if (future) {
      push(
        "CM-5",
        `commit must not predict a future version (v${future} > v${currentVersion})`,
      );
    }
  }

  // CM-9: direct-push equivalent of a PR Verification section.
  const touchedFiles = options.changedFiles ?? options.stagedFiles ?? options.files;
  if (
    Array.isArray(touchedFiles) &&
    touchedFiles.length > 0 &&
    touchedFiles.some(isCodePath) &&
    !release &&
    !REVERT.test(subject)
  ) {
    const section = verificationSection(bodyLines);
    if (!section.present) {
      push("CM-9", "commits touching src/** or addon/** need a 'Verification' section");
    } else if (!section.valid) {
      push("CM-9", "Verification needs a '- ' evidence line or 'n/a -- <reason>'");
    }
  }

  return violations;
}

function readRevMessage(rev, root = ROOT) {
  return git(["show", "-s", "--format=%B", rev], root).replace(/\r\n?/g, "\n");
}

function parseStagedFileList(text) {
  const files = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length >= 3 && /^[RC]/.test(parts[0])) {
      files.add(parts[1]);
      files.add(parts[2]);
    } else {
      files.add(parts[parts.length - 1]);
    }
  }
  return [...files];
}

function readCommentChar(root) {
  try {
    const value = git(["config", "--get", "core.commentChar"], root).trim();
    if (value && value !== "auto") return value;
  } catch {
    // default Git comment character
  }
  return "#";
}

function readPackageVersion(root) {
  for (const dir of [root, ROOT]) {
    try {
      const pkg = readJson(path.join(dir, "package.json"));
      if (typeof pkg.version === "string") return pkg.version;
    } catch {
      // try the next package.json
    }
  }
  return undefined;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/checkCommitMessage.mjs --file <path> | --revs <sha,...> | --range <base>..<head>\n" +
        "       [--staged|--staged-files <path>] [--root <dir>] [--package-version <version>] [--report] [--json]\n",
    );
    return 0;
  }
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const reportAll = argv.includes("--report");
  const json = argv.includes("--json");
  const root = option("--root") ? path.resolve(option("--root")) : ROOT;
  const explicitVersion = option("--package-version");
  const file = option("--file");
  const revs = option("--revs");
  const range = option("--range");
  const staged = argv.includes("--staged");
  const stagedFilesOption = option("--staged-files");

  let entries = [];
  try {
    let stagedFiles;
    if (staged) stagedFiles = stagedChangedPaths(root);
    else if (stagedFilesOption) {
      stagedFiles = parseStagedFileList(readFileSync(stagedFilesOption, "utf8"));
    }
    const fallbackVersion = readPackageVersion(root);
    if (file) {
      const indexMode = staged || Boolean(stagedFilesOption);
      entries = [
        {
          label: file,
          message: readFileSync(file, "utf8"),
          stagedFiles: stagedFiles ?? [],
          currentVersion:
            explicitVersion ??
            (indexMode ? stagedPackageVersion(root) ?? fallbackVersion : fallbackVersion),
        },
      ];
    } else if (revs || range) {
      const list = revs
        ? revs
            .split(",")
            .map((rev) => rev.trim())
            .filter(Boolean)
        : commitsInRange(range, root);
      if (list.length === 0) throw new Error("no commits to check");
      entries = list.map((rev) => ({
        label: rev,
        message: readRevMessage(rev, root),
        changedFiles: changedPaths(rev, root),
        currentVersion: explicitVersion ?? packageVersionAt(rev, root) ?? fallbackVersion,
      }));
    } else {
      process.stderr.write(
        "check:commit-msg: one of --file, --revs or --range is required\n",
      );
      return 2;
    }
  } catch (error) {
    process.stderr.write(`check:commit-msg: ${error.message}\n`);
    return 2;
  }

  const commentChar = readCommentChar(root);
  const violations = [];
  let checked = 0;
  for (const entry of entries) {
    checked += 1;
    const found = checkMessage(entry.message, {
      currentVersion: entry.currentVersion,
      stagedFiles: entry.stagedFiles,
      changedFiles: entry.changedFiles,
      commentChar,
    });
    for (const violation of found) violations.push({ label: entry.label, ...violation });
    if (found.length > 0 && !reportAll) break;
  }

  if (violations.length > 0) {
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: false, checked, violations }, null, 2)}\n`);
    } else {
      for (const violation of violations) process.stderr.write(`${violation.message}\n`);
      process.stdout.write(`check:commit-msg failed (${checked} commits)\n`);
    }
    return 1;
  }
  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: true, checked }, null, 2)}\n`);
  } else {
    process.stdout.write(`check:commit-msg passed (${checked} commits)\n`);
  }
  return 0;
}

export { AGENT_ATTRIBUTION, TYPES, checkMessage as checkCommitMessage };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
