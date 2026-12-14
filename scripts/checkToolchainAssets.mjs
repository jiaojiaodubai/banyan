#!/usr/bin/env node
/**
 * Verify the generated style-editor lint bundle against toolchain.lock.json:addonAssets.
 *
 * The lint plugin is downloaded from the pinned toolchain and copied into the addon with a
 * generated header. Hand-editing either generated file silently changes what style authors
 * run, so the hashes are part of the lock. Regenerate with `pnpm gen:style-lint`; never edit
 * the outputs by hand.
 *
 * Usage: node scripts/checkToolchainAssets.mjs [--root <dir>]
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function validateToolchainAssets(root = ROOT) {
  const lock = JSON.parse(readFileSync(path.join(root, "toolchain.lock.json"), "utf8"));
  const assets = lock.addonAssets ?? {};
  const errors = [];
  const names = Object.keys(assets);
  if (names.length === 0) {
    errors.push("check:toolchain: toolchain.lock.json has no addonAssets");
    return errors;
  }
  for (const [name, expected] of Object.entries(assets)) {
    const file = path.join(root, "addon/content/styleEditor", name);
    if (!existsSync(file)) {
      errors.push(`check:toolchain: missing ${name}; run pnpm gen:style-lint`);
      continue;
    }
    const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (actual !== expected) {
      errors.push(
        `check:toolchain: ${name} hash ${actual} != toolchain.lock.json ${expected}; run pnpm gen:style-lint`,
      );
    }
  }
  return errors;
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("Usage: node scripts/checkToolchainAssets.mjs [--root <dir>]\n");
    return 0;
  }
  const rootIndex = argv.indexOf("--root");
  const root = rootIndex >= 0 && argv[rootIndex + 1] ? path.resolve(argv[rootIndex + 1]) : ROOT;
  const errors = validateToolchainAssets(root);
  if (errors.length) {
    for (const error of errors) process.stderr.write(`${error}\n`);
    return 1;
  }
  process.stdout.write("check:toolchain passed\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
