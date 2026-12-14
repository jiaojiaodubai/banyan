#!/usr/bin/env node
/**
 * Validate the agent rule registry (S0 bootstrap).
 *
 * The registry is the single source of truth for rules that used to live only in prose:
 * - every AGENTS.md non-negotiable has a rule id in agent/rules.json;
 * - every enforced rule names a real check (agent/check-manifest.json) and proof
 *   (agent/check-proofs.json);
 * - pending rules name the slice that will enforce them;
 * - judgment rules name their owner and trigger;
 * - exceptions have an expiry and an approver;
 * - the generated matrix in docs/AGENTS_MAINTENANCE.md matches the registry;
 * - alias fixtures are static parser samples and never execute later checks.
 *
 * Bootstrap scope (S0): rules may be `pending` until the slice that enforces them lands.
 * Every later slice that marks a rule `enforced` must also ship its negative proof.
 *
 * Usage:
 *   node scripts/checkRules.mjs [--root <dir>] [--json]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateJsonSchema } from "./lib/jsonSchema.mjs";
import { BEGIN_MARKER, END_MARKER, renderMatrix } from "./genRuleMatrix.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RULE_ID = /^R(?:-M)?[0-9]+$/;
const MANUAL_ENTRY = /^manual:([a-z0-9:-]+)$/;
const SCRIPT_ENTRY = new Map([
  ["check:rules", "node scripts/checkRules.mjs"],
  ["check:proofs", "node scripts/checkProofs.mjs"],
  ["check:pr-template", "node scripts/checkPrTemplate.mjs"],
  ["check:commits", "node scripts/checkCommitMessage.mjs"],
  ["check:history", "node scripts/checkHistory.mjs"],
  ["check:verify-range", "node scripts/verifyCommitRange.mjs"],
  ["verify:commit-range", "node scripts/verifyCommitRange.mjs"],
]);
const LINT_CHECKS = [
  "pnpm check:rules",
  "pnpm check:proofs",
  "pnpm check:pr-template",
];
// Fixed repository entry points for the current registry. Each entry must appear
// exactly as written; fake commands, extra lines and conditions do not count.
const ENTRY_WIRING = new Map([
  [
    "hook:pre-commit",
    {
      file: ".githooks/pre-commit",
      command: "node scripts/runPreCommit.mjs",
      target: "scripts/runPreCommit.mjs",
    },
  ],
  [
    "hook:commit-msg",
    {
      file: ".githooks/commit-msg",
      command: 'node scripts/checkCommitMessage.mjs --file "$1" --staged',
      target: "scripts/checkCommitMessage.mjs",
    },
  ],
  [
    "ci:lint",
    {
      file: ".github/workflows/ci.yml",
      command: "pnpm run lint:check",
      script: "lint:check",
    },
  ],
  [
    "ci:commit-range",
    {
      file: ".github/workflows/ci.yml",
      command: 'pnpm check:commits --range "${{ steps.range.outputs.range }}"',
      script: "check:commits",
      condition: "steps.range.outputs.mode != 'rewrite'",
    },
  ],
  [
    "ci:push-range",
    {
      file: ".github/workflows/ci.yml",
      command:
        'pnpm check:history --mode release-line --range "${{ steps.range.outputs.range }}"',
      script: "check:history",
      condition: "steps.range.outputs.mode != 'rewrite'",
    },
  ],
]);

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function parseAgentsRuleIds(agentsText) {
  const ids = [];
  for (const match of agentsText.matchAll(/^\s*-\s+\*\*([A-Za-z0-9-]+)\*\*/gm)) {
    if (RULE_ID.test(match[1])) ids.push(match[1]);
  }
  return ids;
}

export function resolveRunCommand(run, checks) {
  if (!Array.isArray(run) || run.length === 0) return { ok: false, reason: "empty run" };
  const [id, ...args] = run;
  const check = checks.get(id);
  if (!check) return { ok: false, reason: `unknown check "${id}"` };
  const expected = ["pnpm", id];
  if (JSON.stringify(check.command) !== JSON.stringify(expected)) {
    return {
      ok: false,
      reason: `check "${id}" command is ${JSON.stringify(check.command)}, expected ${JSON.stringify(expected)}`,
    };
  }
  if (args.length > 0) {
    return { ok: false, reason: `check "${id}" takes no arguments in this registry` };
  }
  return { ok: true };
}

function validDate(value) {
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function activeLines(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

function validateHookEntry(root, entry, spec) {
  const file = path.join(root, spec.file);
  if (!existsSync(file)) return `entry "${entry}" is missing ${spec.file}`;
  const lines = activeLines(readFileSync(file, "utf8"));
  const expected = ["set -e", spec.command];
  if (
    lines.length !== expected.length ||
    lines.some((line, index) => line !== expected[index])
  ) {
    return `entry "${entry}" in ${spec.file} must contain exactly ${JSON.stringify(expected)}`;
  }
  if (!existsSync(path.join(root, spec.target))) {
    return `entry "${entry}" points at missing ${spec.target}`;
  }
  return null;
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function validateCiEntry(root, entry, spec) {
  const file = path.join(root, spec.file);
  if (!existsSync(file)) return `entry "${entry}" is missing ${spec.file}`;
  const lines = readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
  const jobStart = lines.findIndex((line) => /^  lint:\s*$/.test(line));
  if (jobStart < 0) return `entry "${entry}": jobs.lint is missing in ${spec.file}`;
  let jobEnd = jobStart + 1;
  while (
    jobEnd < lines.length &&
    !(lines[jobEnd].trim() && indentOf(lines[jobEnd]) <= 2)
  ) {
    jobEnd++;
  }
  const job = lines.slice(jobStart, jobEnd);
  if (job.some((line) => /^    (if|continue-on-error)\s*:/.test(line))) {
    return `entry "${entry}" is conditional at job level in ${spec.file}`;
  }
  const steps = [];
  let current = null;
  for (const line of job.slice(1)) {
    const indent = indentOf(line);
    if (!line.trim()) {
      if (current) current.lines.push(line);
    } else if (indent === 6 && line.trimStart().startsWith("- ")) {
      if (current) steps.push(current);
      current = { lines: [line] };
    } else if (current && indent > 6) {
      current.lines.push(line);
    } else if (current) {
      steps.push(current);
      current = null;
    }
  }
  if (current) steps.push(current);
  const runLine = `run: ${spec.command}`;
  const declaredCondition = spec.condition ? `if: ${spec.condition}` : null;
  const wired = steps.some((step) => {
    const conditions = step.lines.filter((line) =>
      /^\s*(?:-\s*)?(if|continue-on-error)\s*:/.test(line),
    );
    if (declaredCondition) {
      if (conditions.length !== 1 || conditions[0].trim() !== declaredCondition) {
        return false;
      }
    }
    else if (conditions.length > 0) {
      return false;
    }
    const runs = step.lines.filter((line) =>
      /^\s*(?:-\s*)?run\s*:/.test(line),
    );
    return runs.length === 1 && runs[0].trim() === runLine;
  });
  if (!wired) {
    return declaredCondition
      ? `entry "${entry}" is not wired with its declared condition (${declaredCondition}) in a jobs.lint step in ${spec.file}`
      : `entry "${entry}" is not an unconditional run in a jobs.lint step in ${spec.file}`;
  }
  return null;
}

function validateEntry(root, entry, scripts) {
  const manual = MANUAL_ENTRY.exec(entry);
  if (manual) {
    return Object.hasOwn(scripts, manual[1])
      ? null
      : `entry "${entry}" names missing package.json script "${manual[1]}"`;
  }
  const spec = ENTRY_WIRING.get(entry);
  if (!spec) return `entry "${entry}" is not a known repository entry point`;
  if (spec.script && !Object.hasOwn(scripts, spec.script)) {
    return `entry "${entry}" names missing package.json script "${spec.script}"`;
  }
  return entry.startsWith("hook:")
    ? validateHookEntry(root, entry, spec)
    : validateCiEntry(root, entry, spec);
}

function validateScripts(root, scripts) {
  const errors = [];
  for (const [name, expected] of SCRIPT_ENTRY) {
    if (scripts?.[name] !== expected) {
      errors.push(
        `package.json.scripts["${name}"] must be "${expected}" (found ${JSON.stringify(scripts?.[name])})`,
      );
      continue;
    }
    const target = expected.startsWith("node ") ? expected.slice(5) : null;
    if (target && !existsSync(path.join(root, target))) {
      errors.push(`package.json.scripts["${name}"] points at missing ${target}`);
    }
  }
  const chain =
    typeof scripts?.["lint:check"] === "string"
      ? scripts["lint:check"].split(" && ").map((step) => step.trim())
      : [];
  const at = chain.indexOf(LINT_CHECKS[0]);
  if (
    at < 0 ||
    chain.slice(at, at + LINT_CHECKS.length).join(" && ") !==
      LINT_CHECKS.join(" && ")
  ) {
    errors.push(
      `package.json.scripts["lint:check"] must call ${LINT_CHECKS.join(" && ")} in order`,
    );
  }
  return errors;
}

export function validateRuleRegistry(root = ROOT) {
  const errors = [];
  const file = (name) => path.join(root, name);
  const read = (name) => {
    try {
      return readFileSync(file(name), "utf8");
    } catch (error) {
      errors.push(`cannot read ${name}: ${error.message}`);
      return null;
    }
  };

  const rulesText = read("agent/rules.json");
  const proofsText = read("agent/check-proofs.json");
  const manifestText = read("agent/check-manifest.json");
  const aliasesText = read("agent/check-aliases.json");
  const agentsText = read("AGENTS.md");
  const rulesSchemaText = read("agent/schema/rules.schema.json");
  const proofsSchemaText = read("agent/schema/proofs.schema.json");
  const maintenanceText = read("docs/AGENTS_MAINTENANCE.md");
  const pkgText = read("package.json");
  if (errors.length) return errors;

  const rules = JSON.parse(rulesText);
  const proofs = JSON.parse(proofsText);
  const manifest = JSON.parse(manifestText);
  const aliases = JSON.parse(aliasesText);
  const rulesSchema = JSON.parse(rulesSchemaText);
  const proofsSchema = JSON.parse(proofsSchemaText);
  let scripts = {};
  try {
    scripts = JSON.parse(pkgText).scripts ?? {};
  } catch (error) {
    errors.push(`package.json: ${error.message}`);
  }
  errors.push(...validateScripts(root, scripts));

  errors.push(...validateJsonSchema(rulesSchema, rules, "rules.json"));
  errors.push(...validateJsonSchema(proofsSchema, proofs, "check-proofs.json"));

  if (!Array.isArray(manifest.checks) || manifest.checks.length === 0) {
    errors.push("check-manifest.json: checks must be a non-empty array");
  }
  const checks = new Map();
  for (const [index, check] of (manifest.checks ?? []).entries()) {
    const at = `check-manifest.json.checks[${index}]`;
    if (typeof check?.id !== "string" || !check.id.startsWith("check:")) {
      errors.push(`${at}: id must start with "check:"`);
      continue;
    }
    if (checks.has(check.id)) errors.push(`${at}: duplicate check id "${check.id}"`);
    if (!Array.isArray(check.command) || check.command.length < 2) {
      errors.push(`${at}: command must be a non-empty array`);
    }
    if (!Array.isArray(check.entries) || check.entries.length === 0) {
      errors.push(`${at}: entries must be a non-empty array`);
    } else {
      for (const entry of check.entries) {
        const problem = validateEntry(root, entry, scripts);
        if (problem) errors.push(`${at}.entries: ${problem}`);
      }
    }
    if (
      Array.isArray(check.command) &&
      check.command[0] === "pnpm" &&
      check.command[1] &&
      !Object.hasOwn(scripts, check.command[1])
    ) {
      errors.push(`${at}: command references missing package.json script "${check.command[1]}"`);
    }
    checks.set(check.id, check);
  }

  const proofIds = new Set();
  for (const [index, proof] of (proofs.proofs ?? []).entries()) {
    if (proofIds.has(proof.id)) errors.push(`check-proofs.json.proofs[${index}]: duplicate proof id "${proof.id}"`);
    proofIds.add(proof.id);
  }

  const agentsIds = parseAgentsRuleIds(agentsText ?? "");
  const agentsSet = new Set(agentsIds);
  if (agentsIds.length !== agentsSet.size) {
    errors.push("AGENTS.md: duplicate rule ids in Non-negotiables");
  }

  const ruleIds = new Set();
  const nonMetaIds = new Set();
  for (const [index, rule] of (rules.rules ?? []).entries()) {
    const at = `rules.json.rules[${index}] (${rule.id ?? "?"})`;
    if (ruleIds.has(rule.id)) errors.push(`${at}: duplicate rule id`);
    ruleIds.add(rule.id);
    if (!rule.meta) nonMetaIds.add(rule.id);

    if (rule.status === "enforced") {
      if (!Array.isArray(rule.enforcedBy) || rule.enforcedBy.length === 0) {
        errors.push(`${at}: enforced rules need a non-empty enforcedBy array`);
      } else {
        for (const [enforcementIndex, enforcement] of rule.enforcedBy.entries()) {
          const result = resolveRunCommand(enforcement.run, checks);
          if (!result.ok) errors.push(`${at}.enforcedBy[${enforcementIndex}]: ${result.reason}`);
          if (!proofIds.has(enforcement.proof)) {
            errors.push(`${at}.enforcedBy[${enforcementIndex}]: unknown proof "${enforcement.proof}"`);
          }
          const check = checks.get(enforcement.run?.[0]);
          for (const entry of enforcement.entry ?? []) {
            if (!/^(hook|ci):[a-z0-9-]+$/.test(entry)) {
              errors.push(`${at}.enforcedBy[${enforcementIndex}]: invalid entry "${entry}"`);
              continue;
            }
            if (check && !(check.entries ?? []).includes(entry)) {
              errors.push(
                `${at}.enforcedBy[${enforcementIndex}]: entry "${entry}" is not registered on ${enforcement.run[0]}`,
              );
            }
            const problem = validateEntry(root, entry, scripts);
            if (problem) {
              errors.push(`${at}.enforcedBy[${enforcementIndex}]: ${problem}`);
            }
          }
        }
      }
    }
    if (rule.status === "pending" && !rule.slice) {
      errors.push(`${at}: pending rules need a slice naming where enforcement lands`);
    }
    if (rule.status === "judgment" && !rule.judgment) {
      errors.push(`${at}: judgment rules need a judgment owner/why/trigger object`);
    }
    if (rule.status === "delete-pending" && !rule.exception) {
      errors.push(`${at}: delete-pending rules need an exception with expiry and approvedBy`);
    }
    if (rule.exception) {
      if (!validDate(rule.exception.expiry)) errors.push(`${at}: exception expiry must be YYYY-MM-DD`);
      else if (Date.parse(`${rule.exception.expiry}T23:59:59Z`) < Date.now()) {
        errors.push(`${at}: exception expired on ${rule.exception.expiry}`);
      }
      if (typeof rule.exception.approvedBy !== "string" || rule.exception.approvedBy.length === 0) {
        errors.push(`${at}: exception needs approvedBy`);
      }
    }
    if (rule.decisionGate) {
      const decisionsPath = path.join(root, "agent/decisions.json");
      if (!existsSync(decisionsPath)) {
        errors.push(`${at}: decisionGate referenced but agent/decisions.json is missing`);
      } else {
        const decisions = readJson(decisionsPath);
        for (const decision of rule.decisionGate) {
          if (!(decision in (decisions.decisions ?? {}))) {
            errors.push(`${at}: decisionGate ${decision} is not frozen in agent/decisions.json`);
          }
        }
      }
    }
  }

  for (const id of nonMetaIds) {
    if (!agentsSet.has(id)) errors.push(`rules.json: non-meta rule ${id} is missing from AGENTS.md`);
  }
  for (const id of agentsSet) {
    if (!ruleIds.has(id)) errors.push(`AGENTS.md: rule ${id} is missing from agent/rules.json`);
  }

  for (const [index, alias] of (aliases.aliases ?? []).entries()) {
    const at = `check-aliases.json.aliases[${index}]`;
    if (!Array.isArray(alias.input) || alias.input.length === 0) errors.push(`${at}: input must be a non-empty array`);
    if (!Array.isArray(alias.canonical) || alias.canonical.length === 0) {
      errors.push(`${at}: canonical must be a non-empty array`);
    }
    if (alias.staticFixture !== true) errors.push(`${at}: S0 aliases must be staticFixture: true`);
    if (alias.input?.[0] && checks.has(alias.input[0])) {
      errors.push(`${at}: alias "${alias.input[0]}" shadows a real check`);
    }
  }

  const rendered = renderMatrix(rules);
  if (maintenanceText && !maintenanceText.includes(BEGIN_MARKER)) {
    errors.push("docs/AGENTS_MAINTENANCE.md: missing generated matrix BEGIN marker");
  } else if (maintenanceText && !maintenanceText.includes(END_MARKER)) {
    errors.push("docs/AGENTS_MAINTENANCE.md: missing generated matrix END marker");
  } else if (maintenanceText) {
    const start = maintenanceText.indexOf(BEGIN_MARKER);
    const end = maintenanceText.indexOf(END_MARKER);
    if (maintenanceText.slice(start, end + END_MARKER.length) !== rendered) {
      errors.push("docs/AGENTS_MAINTENANCE.md: generated rule matrix is stale; run `pnpm gen:rule-matrix`");
    }
  }

  return errors;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/checkRules.mjs [--root <dir>] [--json]\n" +
        "Validate agent/rules.json against AGENTS.md, the check manifest, the proof ledger and the generated matrix.\n",
    );
    return 0;
  }
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 && argv[rootIndex + 1] ? path.resolve(argv[rootIndex + 1]) : ROOT;
  const errors = validateRuleRegistry(root);
  if (errors.length) {
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ ok: false, errors }, null, 2)}\n`);
    } else {
      process.stderr.write("check:rules failed:\n");
      for (const error of errors) process.stderr.write(`- ${error}\n`);
    }
    return 1;
  }
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ ok: true }, null, 2)}\n`);
  } else {
    process.stdout.write("check:rules passed\n");
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
