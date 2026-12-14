#!/usr/bin/env node
/**
 * Validate the proof ledger (agent/check-proofs.json): every proof names an existing
 * negative test (selfTest / fixture / mutation) or a pinned historical object, and every
 * enforced rule in agent/rules.json has a proof.
 *
 * S0 bootstrap: only selfTest proofs exist. They are executed by `pnpm test:node`; this
 * validator checks that the referenced test file exists and is picked up by the Node test
 * glob, without running S1-S7 checks.
 *
 * Usage:
 *   node scripts/checkProofs.mjs [--root <dir>] [--json]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateJsonSchema } from "./lib/jsonSchema.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function validateProofLedger(root = ROOT) {
  const errors = [];
  const read = (name) => {
    try {
      const file = path.join(root, name);
      if (!existsSync(file)) {
        errors.push(`missing ${name}`);
        return null;
      }
      return readFileSync(file, "utf8");
    } catch (error) {
      errors.push(`cannot read ${name}: ${error.message}`);
      return null;
    }
  };

  const proofsText = read("agent/check-proofs.json");
  const schemaText = read("agent/schema/proofs.schema.json");
  const rulesText = read("agent/rules.json");
  if (errors.length) return errors;

  const proofsFile = JSON.parse(proofsText);
  const schema = JSON.parse(schemaText);
  const rules = JSON.parse(rulesText);
  errors.push(...validateJsonSchema(schema, proofsFile, "check-proofs.json"));

  const ids = new Set();
  const referenced = new Set();
  for (const rule of rules.rules ?? []) {
    for (const enforcement of rule.enforcedBy ?? []) {
      if (enforcement.proof) referenced.add(enforcement.proof);
    }
  }

  for (const [index, proof] of (proofsFile.proofs ?? []).entries()) {
    const at = `check-proofs.json.proofs[${index}] (${proof.id ?? "?"})`;
    if (ids.has(proof.id)) errors.push(`${at}: duplicate proof id`);
    ids.add(proof.id);
    if (proof.type === "selfTest") {
      if (!proof.test) {
        errors.push(`${at}: selfTest proof needs a test path`);
        continue;
      }
      const testPath = path.join(root, proof.test);
      if (!proof.test.startsWith("tests-node/") || !proof.test.endsWith(".test.ts")) {
        errors.push(`${at}: selfTest must point into tests-node/**/*.test.ts`);
      }
      if (!existsSync(testPath)) errors.push(`${at}: test file does not exist: ${proof.test}`);
      if (proof.expected?.exit !== 0) errors.push(`${at}: selfTest expected.exit must be 0`);
    } else if (proof.type === "fixture" || proof.type === "mutation") {
      if (!proof.test) errors.push(`${at}: ${proof.type} proof needs a test path`);
      else if (!existsSync(path.join(root, proof.test))) {
        errors.push(`${at}: fixture test does not exist: ${proof.test}`);
      }
      if (!Array.isArray(proof.expected?.stderrIncludes) || proof.expected.stderrIncludes.length === 0) {
        errors.push(`${at}: ${proof.type} proof must record expected.stderrIncludes`);
      }
    } else if (proof.type === "immutable-commit") {
      if (!Array.isArray(proof.revs) || proof.revs.length === 0) {
        errors.push(`${at}: immutable-commit proof needs pinned revs`);
      }
      if (!Array.isArray(proof.command) || proof.command.length === 0) {
        errors.push(`${at}: immutable-commit proof needs the command that fails`);
      }
    }
  }

  for (const proofId of referenced) {
    if (!ids.has(proofId)) errors.push(`rules.json: enforcement references unknown proof "${proofId}"`);
  }
  // S0 invariant: no orphan proof entries; every ledger row must be referenced by a rule.
  for (const proof of proofsFile.proofs ?? []) {
    if (!referenced.has(proof.id)) errors.push(`check-proofs.json: proof "${proof.id}" is not referenced by any rule`);
  }

  return errors;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/checkProofs.mjs [--root <dir>] [--json]\n" +
        "Validate agent/check-proofs.json and that enforced rules reference existing proofs.\n",
    );
    return 0;
  }
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 && argv[rootIndex + 1] ? path.resolve(argv[rootIndex + 1]) : ROOT;
  const errors = validateProofLedger(root);
  if (errors.length) {
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ ok: false, errors }, null, 2)}\n`);
    } else {
      process.stderr.write("check:proofs failed:\n");
      for (const error of errors) process.stderr.write(`- ${error}\n`);
    }
    return 1;
  }
  process.stdout.write("check:proofs passed\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
