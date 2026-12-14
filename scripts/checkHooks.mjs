#!/usr/bin/env node
/**
 * Verify that the repository's five hooks are installed from `.githooks` or
 * are the same files executed via `core.hooksPath=.githooks`.
 *
 * Installation is checked by content, not by the `banyan-hook:*` marker alone:
 * a marker-only or custom hook is preserved and reported as an unknown chain.
 * External `core.hooksPath` locations cannot be proven by the repository, so
 * they are explicitly reported as `chain unknown` rather than as installed.
 *
 * Usage: node scripts/checkHooks.mjs [--root <dir>] [--json]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  configuredHooksPath,
  resolveHooksDir,
  samePath,
} from "./lib/hookPaths.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK_NAMES = [
  "pre-commit",
  "commit-msg",
  "pre-push",
  "post-commit",
  "post-rewrite",
];

function hasMarker(text, name) {
  return new RegExp(`^# banyan-hook:${name}$`, "m").test(text);
}

export function checkHooks(root = ROOT) {
  const repoRoot = path.resolve(root);
  const errors = [];
  const statuses = [];
  const sourceDir = path.join(repoRoot, ".githooks");
  const sourceTexts = new Map();

  for (const name of HOOK_NAMES) {
    const source = path.join(sourceDir, name);
    if (!existsSync(source)) {
      errors.push(`HOOKS: missing .githooks/${name}`);
      continue;
    }
    const text = readFileSync(source, "utf8");
    sourceTexts.set(name, text);
    if (!hasMarker(text, name)) {
      errors.push(`HOOKS: .githooks/${name} lacks the banyan-hook:${name} marker`);
    }
  }

  const configured = configuredHooksPath(repoRoot);
  const configuredDir = configured ? path.resolve(repoRoot, configured) : "";
  const externalHooksPath =
    configuredDir !== "" && !samePath(configuredDir, sourceDir);

  let hooksDir;
  try {
    hooksDir = resolveHooksDir(repoRoot);
  } catch (error) {
    errors.push(
      `HOOKS: cannot resolve actual Git hook directory: ${error.message}; chain unknown`,
    );
    return { errors, statuses };
  }

  for (const name of HOOK_NAMES) {
    const actual = path.join(hooksDir, name);

    if (!existsSync(actual)) {
      if (externalHooksPath) {
        statuses.push({
          name,
          status: `chain unknown (custom hooksPath ${configuredDir}; missing ${actual})`,
        });
      } else {
        errors.push(
          `HOOKS: ${name} is not installed; run node scripts/installGitHooks.mjs`,
        );
        statuses.push({ name, status: "missing" });
      }
      continue;
    }

    const source = path.join(sourceDir, name);
    if (samePath(actual, source)) {
      statuses.push({ name, status: "installed (repository .githooks)" });
      continue;
    }

    let actualText;
    try {
      actualText = readFileSync(actual, "utf8");
    } catch (error) {
      errors.push(
        `HOOKS: cannot read installed hook ${actual}: ${error.message}; chain unknown`,
      );
      statuses.push({ name, status: "unreadable (chain unknown; preserved)" });
      continue;
    }

    const sourceText = sourceTexts.get(name);
    if (sourceText !== undefined && actualText === sourceText) {
      statuses.push({
        name,
        status: externalHooksPath
          ? `installed (content matches .githooks; custom hooksPath ${configuredDir})`
          : "installed",
      });
      continue;
    }

    if (externalHooksPath) {
      statuses.push({
        name,
        status: `chain unknown (custom hooksPath ${configuredDir}; ${actual} differs from .githooks/${name}; preserved)`,
      });
      continue;
    }

    const detail = hasMarker(actualText, name)
      ? `has the banyan-hook:${name} marker but its content does not match .githooks/${name}`
      : `is custom and its content does not match .githooks/${name}`;
    errors.push(
      `HOOKS: ${name} ${detail} (mismatch); chain unknown (existing hook preserved; integrate manually)`,
    );
    statuses.push({
      name,
      status: "custom-chain (chain unknown; preserved)",
    });
  }

  return { errors, statuses };
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/checkHooks.mjs [--root <dir>] [--json]\n",
    );
    return 0;
  }
  const rootIndex = argv.indexOf("--root");
  const root =
    rootIndex >= 0 && argv[rootIndex + 1]
      ? path.resolve(argv[rootIndex + 1])
      : ROOT;
  const result = checkHooks(root);
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const status of result.statuses)
      process.stdout.write(`hook ${status.name}: ${status.status}\n`);
    for (const error of result.errors) process.stderr.write(`${error}\n`);
  }
  return result.errors.length ? 1 : 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
