#!/usr/bin/env node
/**
 * Generate the rule -> enforcement matrix block in docs/AGENTS_MAINTENANCE.md
 * from agent/rules.json. The JSON file is the single source of truth; humans edit
 * it, never the generated table.
 *
 * Usage:
 *   node scripts/genRuleMatrix.mjs --write   # rewrite the generated block
 *   node scripts/genRuleMatrix.mjs --check   # fail when the block is stale
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BEGIN_MARKER =
  "<!-- BEGIN GENERATED RULE MATRIX (source: agent/rules.json; regenerate: pnpm gen:rule-matrix) -->";
export const END_MARKER = "<!-- END GENERATED RULE MATRIX -->";

function cell(value) {
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function enforcementOf(rule) {
  if (rule.status === "enforced") {
    const items = rule.enforcedBy ?? [];
    if (items.length === 0) return "enforced (missing enforcement entry)";
    return items
      .map((item) => {
        const command = item.run.join(" ");
        const proof = item.proof ? `; proof: ${item.proof}` : "";
        return `${command} (${item.entry.join(", ")})${proof}`;
      })
      .join("; ");
  }
  if (rule.status === "pending") return `pending: ${rule.slice ?? "unscheduled"}`;
  if (rule.status === "judgment") return `judgment: ${rule.judgment?.owner ?? "unowned"}`;
  if (rule.status === "delete-pending") return "delete pending";
  return rule.status;
}

export function renderMatrix(rulesFile) {
  const rows = rulesFile.rules.map((rule) => {
    return `| ${cell(rule.id)} | ${cell(rule.scope ?? "")} | ${cell(rule.text)} | ${cell(enforcementOf(rule))} | ${cell(rule.status)} | ${cell(rule.source)} |`;
  });
  return [
    BEGIN_MARKER,
    "<!-- prettier-ignore -->",
    "| Rule | Scope | Summary | Enforcement | Status | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    END_MARKER,
  ].join("\n");
}

export function replaceMatrixBlock(document, rendered) {
  const start = document.indexOf(BEGIN_MARKER);
  const end = document.indexOf(END_MARKER);
  if (start < 0 || end < 0 || end < start) {
    throw new Error(
      "docs/AGENTS_MAINTENANCE.md is missing the generated matrix markers; add the BEGIN/END marker pair before running this generator.",
    );
  }
  if (document.indexOf(BEGIN_MARKER, start + 1) >= 0 || document.indexOf(END_MARKER, end + 1) >= 0) {
    throw new Error("docs/AGENTS_MAINTENANCE.md has duplicate generated matrix markers");
  }
  return `${document.slice(0, start)}${rendered}${document.slice(end + END_MARKER.length)}`;
}

export function checkRuleMatrix(root = ROOT) {
  const rulesFile = JSON.parse(readFileSync(path.join(root, "agent/rules.json"), "utf8"));
  const document = readFileSync(path.join(root, "docs/AGENTS_MAINTENANCE.md"), "utf8");
  const rendered = renderMatrix(rulesFile);
  const updated = replaceMatrixBlock(document, rendered);
  return {
    ok: updated === document,
    rendered,
    updated,
  };
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/genRuleMatrix.mjs [--write|--check] [--root <dir>]\n",
    );
    return 0;
  }
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 && argv[rootIndex + 1] ? path.resolve(argv[rootIndex + 1]) : ROOT;
  const write = argv.includes("--write");
  const rulesFile = JSON.parse(readFileSync(path.join(root, "agent/rules.json"), "utf8"));
  const documentPath = path.join(root, "docs/AGENTS_MAINTENANCE.md");
  const document = readFileSync(documentPath, "utf8");
  const rendered = renderMatrix(rulesFile);
  if (write) {
    writeFileSync(documentPath, replaceMatrixBlock(document, rendered));
    process.stdout.write("gen:rule-matrix wrote the rule matrix block\n");
    return 0;
  }
  const updated = replaceMatrixBlock(document, rendered);
  if (updated !== document) {
    process.stderr.write(
      "gen:rule-matrix: the generated rule matrix is stale; run `pnpm gen:rule-matrix`\n",
    );
    return 1;
  }
  process.stdout.write("gen:rule-matrix is up to date\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
