#!/usr/bin/env node
/**
 * Validate .github/pull_request_template.md (J1).
 *
 * The template is the PR-side carrier of the direct-push `## Verification` rule
 * (CM-9). Keep it small: required H2 sections only, no duplicate headings, <=40 lines.
 *
 * Usage: node scripts/checkPrTemplate.mjs [--root <dir>]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED = [
  "## Why",
  "## What changed",
  "## Scope",
  "## Tradeoffs",
  "## Blast Radius",
  "## Verification",
];
const MAX_LINES = 40;

export function validatePrTemplate(root = ROOT) {
  const file = path.join(root, ".github/pull_request_template.md");
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const errors = [];
  if (lines.length > MAX_LINES) errors.push(`template has ${lines.length} lines (limit ${MAX_LINES})`);
  for (const heading of REQUIRED) {
    const count = lines.filter((line) => line.trim() === heading).length;
    if (count !== 1) errors.push(`${heading} must appear exactly once (found ${count})`);
  }
  const headings = lines.filter((line) => /^## /.test(line)).map((line) => line.trim());
  for (const heading of headings) {
    if (!REQUIRED.includes(heading)) errors.push(`unexpected heading: ${heading}`);
  }
  if (!text.includes("Verification")) errors.push("template must carry a Verification section");
  return errors;
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("Usage: node scripts/checkPrTemplate.mjs [--root <dir>]\n");
    return 0;
  }
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 && argv[rootIndex + 1] ? path.resolve(argv[rootIndex + 1]) : ROOT;
  const errors = validatePrTemplate(root);
  if (errors.length) {
    process.stderr.write("check:pr-template failed:\n");
    for (const error of errors) process.stderr.write(`- ${error}\n`);
    return 1;
  }
  process.stdout.write("check:pr-template passed\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
