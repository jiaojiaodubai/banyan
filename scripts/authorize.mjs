#!/usr/bin/env node
/**
 * Local authorization friction record (F3).
 *
 * This is an AUDIT record, not proof of authorization: a CLI caller can forge the
 * --user-quote text. It exists so irreversible local actions leave a trace (who asked, for
 * which refs, why, until when) and so pre-push can refuse tag moves/deletes/force-pushes
 * that have no recent record. It cannot stop `git push --no-verify`, `git tag -f`, `gh`, or
 * GitHub web/API actions; those boundaries are documented instead of overclaimed.
 *
 * Usage:
 *   node scripts/authorize.mjs --action tag-move --refs refs/tags/v1.0.0 \
 *     --reason "re-issue beta" --user-quote "go ahead" [--expires 10m] [--root DIR]
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commonBanyanDir } from "./lib/hookPaths.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ACTIONS = new Set([
  "tag-move",
  "force-push",
  "filter-repo",
  "history-rewrite",
  "delete-refs",
  "delete-dir",
]);

export function authorizationDir(root = ROOT) {
  return path.join(commonBanyanDir(root), "authorizations");
}

function parseExpiry(value, now = Date.now()) {
  if (!value) return null;
  const match = /^(\d+)([mhd])$/.exec(value.trim());
  if (!match) return null;
  const multipliers = { m: 60_000, h: 3_600_000, d: 86_400_000 };
  return new Date(now + Number(match[1]) * multipliers[match[2]]).toISOString();
}

export function createAuthorization({ root = ROOT, action, refs, reason, userQuote, expires = "10m" }) {
  if (!ACTIONS.has(action)) throw new Error(`unknown action: ${action}`);
  if (!Array.isArray(refs) || refs.length === 0) throw new Error("at least one --refs entry is required");
  if (!reason?.trim()) throw new Error("--reason is required");
  if (!userQuote?.trim()) throw new Error("--user-quote is required");
  const createdAt = new Date().toISOString();
  const expiresAt = parseExpiry(expires);
  if (!expiresAt) throw new Error("--expires must be <n>m, <n>h or <n>d");
  const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const record = {
    version: 1,
    id,
    action,
    refs,
    reason: reason.trim(),
    userQuote: userQuote.trim(),
    createdAt,
    expiresAt,
    nonce: randomUUID(),
  };
  const dir = authorizationDir(root);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return { file, record };
}

function globMatches(ref, pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(ref);
}

export function findAuthorization({ root = ROOT, action, ref, now = Date.now() }) {
  const dir = authorizationDir(root);
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  for (const name of entries.filter((entry) => entry.endsWith(".json")).sort()) {
    let record;
    try {
      record = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
    } catch {
      continue;
    }
    if (record.action !== action) continue;
    if (!Array.isArray(record.refs)) continue;
    if (!record.refs.some((pattern) => globMatches(ref, pattern))) continue;
    const expiresAt = Date.parse(record.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt < now) continue;
    return record;
  }
  return null;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/authorize.mjs --action <action> --refs <glob[,glob]> --reason <text> " +
        "--user-quote <text> [--expires 10m] [--root <dir>]\n",
    );
    return 0;
  }
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  try {
    const root = option("--root") ? path.resolve(option("--root")) : ROOT;
    const refs = (option("--refs") ?? "")
      .split(",")
      .map((ref) => ref.trim())
      .filter(Boolean);
    const { file, record } = createAuthorization({
      root,
      action: option("--action"),
      refs,
      reason: option("--reason"),
      userQuote: option("--user-quote"),
      expires: option("--expires"),
    });
    process.stdout.write(`Authorized ${record.action} for ${record.refs.join(",")} until ${record.expiresAt}\n`);
    process.stdout.write(`Wrote ${file}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
