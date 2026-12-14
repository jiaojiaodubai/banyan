#!/usr/bin/env node
/**
 * Local-path / privacy scanner for tracked parent-repository text files (C3).
 *
 * Scans `git ls-files` (never ignored or generated files) for machine-specific paths that
 * must not enter the public repository: Windows user profiles, drive-letter workspace roots,
 * POSIX home directories, DSH session logs and local test logs.
 *
 * Only the text extensions listed in EXTENSIONS are read; other files (YAML, TOML, shell)
 * are not scanned. Matching covers path strings and log file names in the text, not the
 * contents of log files.
 *
 * A real sample needed by a test or document may be waived on the line (or the line above)
 * with:
 *   // banyan:allow privacy -- <reason>; expires YYYY-MM-DD; approved-by <name>
 * The waiver must carry a future expiry and an approver; expired waivers fail.
 *
 * Usage: node scripts/checkPrivacyPatterns.mjs [--root <dir>] [--json]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".MD",
  ".ps1",
  ".ftl",
  ".xhtml",
  ".css",
  ".html",
]);
const SKIP_FILES = new Set(["pnpm-lock.yaml"]);
const PATTERNS = [
  { id: "PRIV-1", name: "Windows user profile", regex: /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+/g },
  { id: "PRIV-2", name: "Windows workspace root", regex: /[A-Za-z]:[\\/]+VIP(?![A-Za-z0-9._-])/g },
  { id: "PRIV-3", name: "POSIX home directory", regex: /\/home\/[A-Za-z0-9._-]+/g },
  { id: "PRIV-4", name: "DSH session store", regex: /\.dsh[\\/]+sessions/g },
  { id: "PRIV-5", name: "local test log", regex: /test-results\.log/g },
];
const WAIVER = /banyan:allow privacy -- (.+?); expires (\d{4}-\d{2}-\d{2}); approved-by (\S+)/;

function listTrackedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
    .split("\0")
    .filter(Boolean);
}

function isTextCandidate(file) {
  if (SKIP_FILES.has(file)) return false;
  if (!EXTENSIONS.has(path.extname(file))) return false;
  return true;
}

function waiverFor(lines, index) {
  const standalone = /^\s*\/\/\s*banyan:allow privacy -- /;
  const candidates = [lines[index]];
  const previous = index - 1;
  if (previous >= 0 && standalone.test(lines[previous])) candidates.push(lines[previous]);
  for (const candidate of candidates) {
    if (!candidate) continue;
    const match = WAIVER.exec(candidate);
    if (!match) continue;
    const [, reason, expiry, approvedBy] = match;
    if (!reason.trim()) continue;
    const end = Date.parse(expiry + "T23:59:59.999Z");
    if (
      !Number.isFinite(end) ||
      end < Date.now() ||
      new Date(end).toISOString().slice(0, 10) !== expiry
    )
      continue;
    if (!approvedBy) continue;
    return { expiry, approvedBy };
  }
  return null;
}

export function scanFileContent(file, content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const violations = [];
  for (const [index, line] of lines.entries()) {
    for (const pattern of PATTERNS) {
      pattern.regex.lastIndex = 0;
      const match = pattern.regex.exec(line);
      if (!match) continue;
      if (waiverFor(lines, index)) continue;
      violations.push({
        file,
        line: index + 1,
        rule: pattern.id,
        name: pattern.name,
        match: match[0],
      });
    }
  }
  return violations;
}

export function validatePrivacy(root = ROOT) {
  if (!existsSync(path.join(root, ".git"))) {
    return [{ file: ".git", line: 1, rule: "PRIV-0", name: "not a git checkout", match: root }];
  }
  const violations = [];
  for (const file of listTrackedFiles(root)) {
    if (!isTextCandidate(file)) continue;
    const absolute = path.join(root, file);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) continue;
    const content = readFileSync(absolute, "utf8");
    violations.push(...scanFileContent(file, content));
  }
  return violations;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("Usage: node scripts/checkPrivacyPatterns.mjs [--root <dir>] [--json]\n");
    return 0;
  }
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 && argv[rootIndex + 1] ? path.resolve(argv[rootIndex + 1]) : ROOT;
  const violations = validatePrivacy(root);
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ ok: violations.length === 0, violations }, null, 2)}\n`);
  } else if (violations.length) {
    process.stderr.write("check:privacy failed:\n");
    for (const violation of violations) {
      process.stderr.write(
        `- ${violation.file}:${violation.line} ${violation.rule}: ${violation.name} ("${violation.match}")\n`,
      );
    }
  } else {
    process.stdout.write("check:privacy passed\n");
  }
  return violations.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
