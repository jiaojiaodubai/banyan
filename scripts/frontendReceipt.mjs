#!/usr/bin/env node
/**
 * Front-end release verification receipt.
 *
 * `scripts/runFrontendGates.mjs --full` writes `agent/frontend-verification.json`
 * only after the real Windows Word gate and the WPS live gate both execute and
 * succeed, with `verify:integrations` passing before and after them.
 *
 * The receipt is a factual record, not an authorization signature. It binds the
 * clean submodule HEADs, the parent gitlinks, the dotm and WPS bundle digests,
 * the dependency lockfiles, the gate contract version/mode and an auditable UTC
 * timestamp. Every recorded path is repository-relative; no local filesystem
 * paths are written.
 *
 * `--verify` is strict: the parent gitlink must already equal the verified
 * submodule HEAD. Local `bumpp.execute` runs before the release commit exists,
 * so only that step may pass `--pending` to accept the recorded pre-update
 * gitlink while the submodule worktree is at the verified HEAD.
 *
 * Usage: node scripts/frontendReceipt.mjs --verify [--pending] [--root <dir>]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const FRONTEND_RECEIPT_PATH = "agent/frontend-verification.json";
export const FRONTEND_RECEIPT_SCHEMA = 1;
export const FRONTEND_GATE_VERSION = 1;
export const WORD_SUBMODULE = "integrations/Banyan-for-Word-VBA";
export const WPS_SUBMODULE = "integrations/Banyan-for-WPS";
export const SUBMODULES = [WPS_SUBMODULE, WORD_SUBMODULE];
export const WORD_DOTM_PATH = "addon/content/integration/Word/Banyan.dotm";
export const WPS_BUNDLE_ROOT = "addon/content/integration/WPS";
export const LOCKFILES = [
  "pnpm-lock.yaml",
  `${WPS_SUBMODULE}/package-lock.json`,
];

const SHA1 = /^[0-9a-f]{40}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const UTC_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

function relativePath(root, relative) {
  return path.join(root, ...relative.split("/"));
}

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function isSafeRelativePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("/") &&
    !/^[A-Za-z]:/u.test(value) &&
    !value.includes("\\") &&
    value
      .split("/")
      .every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

function listRelativeFiles(baseDir, currentDir = baseDir) {
  const files = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const absolute = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listRelativeFiles(baseDir, absolute));
    } else if (entry.isFile()) {
      files.push(path.relative(baseDir, absolute).split(path.sep).join("/"));
    }
  }
  return files.toSorted();
}

function hashDirectory(dir) {
  const files = listRelativeFiles(dir);
  const hash = createHash("sha256");
  let bytes = 0;
  for (const relative of files) {
    const contents = readFileSync(path.join(dir, ...relative.split("/")));
    hash
      .update(relative)
      .update("\0")
      .update(String(contents.length))
      .update("\0")
      .update(contents);
    bytes += contents.length;
  }
  return { files: files.length, bytes, sha256: hash.digest("hex") };
}

function readSubmodulePin(root, relative) {
  const repoDir = relativePath(root, relative);
  if (!existsSync(repoDir)) {
    throw new Error(`FRONTEND-SUBMODULE-MISSING: ${relative}`);
  }
  // An uninitialized submodule directory is empty, so `git -C` would walk up
  // to the parent repository and report the parent HEAD as the submodule's.
  if (!existsSync(path.join(repoDir, ".git"))) {
    throw new Error(
      `FRONTEND-SUBMODULE-UNINITIALIZED: ${relative} is not an initialized git checkout`,
    );
  }
  let head;
  try {
    const topLevel = git(repoDir, ["rev-parse", "--show-toplevel"]).trim();
    if (!samePath(topLevel, repoDir)) {
      throw new Error(
        `FRONTEND-SUBMODULE-UNINITIALIZED: ${relative} HEAD resolves outside the submodule`,
      );
    }
    head = git(repoDir, ["rev-parse", "HEAD"]).trim();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("FRONTEND-")) {
      throw error;
    }
    throw new Error(
      `FRONTEND-SUBMODULE-UNINITIALIZED: ${relative} has no readable HEAD`,
    );
  }
  if (!SHA1.test(head)) {
    throw new Error(`FRONTEND-SUBMODULE-HEAD: invalid ${relative} HEAD`);
  }
  const dirty = git(repoDir, ["status", "--porcelain=v1", "-uall"]).trim();
  if (dirty) {
    throw new Error(
      `FRONTEND-SUBMODULE-DIRTY: ${relative} has uncommitted changes`,
    );
  }
  let treeEntry = "";
  try {
    treeEntry = git(root, ["ls-tree", "HEAD", "--", relative]).trim();
  } catch {
    treeEntry = "";
  }
  const match = /^160000 commit ([0-9a-f]{40})\t/u.exec(treeEntry);
  if (!match) {
    throw new Error(
      `FRONTEND-SUBMODULE-GITLINK: ${relative} is not a tracked gitlink in HEAD`,
    );
  }
  return { path: relative, head, gitlink: match[1] };
}

/** Collect the facts a full front-end acceptance must bind. */
export function collectFrontendFacts({ root = ROOT } = {}) {
  const submodules = {};
  for (const relative of SUBMODULES) {
    submodules[relative] = readSubmodulePin(root, relative);
  }

  const dotmFile = relativePath(root, WORD_DOTM_PATH);
  if (!existsSync(dotmFile)) {
    throw new Error(`FRONTEND-ASSET-MISSING: ${WORD_DOTM_PATH}`);
  }
  const dotm = readFileSync(dotmFile);

  const wpsRoot = relativePath(root, WPS_BUNDLE_ROOT);
  if (!existsSync(wpsRoot) || !statSync(wpsRoot).isDirectory()) {
    throw new Error(`FRONTEND-ASSET-MISSING: ${WPS_BUNDLE_ROOT}`);
  }
  const wpsDirs = readdirSync(wpsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .toSorted();
  if (wpsDirs.length !== 1) {
    throw new Error(
      `FRONTEND-ASSET-AMBIGUOUS: expected one WPS bundle under ${WPS_BUNDLE_ROOT}, found ${wpsDirs.length}`,
    );
  }
  const wpsPath = `${WPS_BUNDLE_ROOT}/${wpsDirs[0]}`;

  const lockfiles = {};
  for (const relative of LOCKFILES) {
    const file = relativePath(root, relative);
    if (!existsSync(file)) {
      throw new Error(`FRONTEND-LOCKFILE-MISSING: ${relative}`);
    }
    lockfiles[relative] = { sha256: sha256(readFileSync(file)) };
  }

  return {
    submodules,
    artifacts: {
      word: {
        path: WORD_DOTM_PATH,
        sha256: sha256(dotm),
        size: dotm.length,
      },
      wps: { path: wpsPath, ...hashDirectory(relativePath(root, wpsPath)) },
    },
    lockfiles,
  };
}

/** Build the full-acceptance receipt object from current repository facts. */
export function createFrontendReceipt({
  root = ROOT,
  verifiedAt = new Date().toISOString(),
  facts,
} = {}) {
  return {
    schemaVersion: FRONTEND_RECEIPT_SCHEMA,
    gateVersion: FRONTEND_GATE_VERSION,
    mode: "full",
    gates: { word: "live", wps: "live" },
    verifiedAt,
    ...(facts ?? collectFrontendFacts({ root })),
  };
}

export function writeFrontendReceipt({ root = ROOT, receipt }) {
  const target = relativePath(root, FRONTEND_RECEIPT_PATH);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  return FRONTEND_RECEIPT_PATH;
}

/**
 * Compare the receipt with the actual worktree facts.
 *
 * Strict verification requires every parent gitlink to equal the verified
 * submodule HEAD. `pending: true` is reserved for the local pre-commit
 * `bumpp.execute` step: it additionally accepts the recorded pre-update
 * gitlink while the submodule worktree is clean at the verified HEAD. CI and
 * the default CLI never accept a pending pointer.
 */
export function verifyFrontendReceipt({ root = ROOT, pending = false } = {}) {
  const target = relativePath(root, FRONTEND_RECEIPT_PATH);
  if (!existsSync(target)) {
    return {
      ok: false,
      errors: [`FRONTEND-RECEIPT-MISSING: ${FRONTEND_RECEIPT_PATH}`],
    };
  }
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(target, "utf8"));
  } catch {
    return {
      ok: false,
      errors: [
        `FRONTEND-RECEIPT-INVALID: ${FRONTEND_RECEIPT_PATH} is not valid JSON`,
      ],
    };
  }
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    return {
      ok: false,
      errors: [
        `FRONTEND-RECEIPT-INVALID: ${FRONTEND_RECEIPT_PATH} must be an object`,
      ],
    };
  }

  const errors = [];
  if (receipt.schemaVersion !== FRONTEND_RECEIPT_SCHEMA) {
    errors.push(
      `FRONTEND-RECEIPT-VERSION: schemaVersion ${JSON.stringify(receipt.schemaVersion)} != ${FRONTEND_RECEIPT_SCHEMA}`,
    );
  }
  if (receipt.gateVersion !== FRONTEND_GATE_VERSION) {
    errors.push(
      `FRONTEND-RECEIPT-VERSION: gateVersion ${JSON.stringify(receipt.gateVersion)} != ${FRONTEND_GATE_VERSION}`,
    );
  }
  if (
    receipt.mode !== "full" ||
    receipt.gates?.word !== "live" ||
    receipt.gates?.wps !== "live"
  ) {
    errors.push(
      "FRONTEND-RECEIPT-MODE: full acceptance requires mode=full, gates.word=live and gates.wps=live",
    );
  }
  if (
    typeof receipt.verifiedAt !== "string" ||
    !UTC_TIMESTAMP.test(receipt.verifiedAt) ||
    Number.isNaN(Date.parse(receipt.verifiedAt))
  ) {
    errors.push(
      "FRONTEND-RECEIPT-TIME: verifiedAt must be an auditable ISO-8601 UTC timestamp",
    );
  }

  if (
    !receipt.submodules ||
    typeof receipt.submodules !== "object" ||
    Array.isArray(receipt.submodules)
  ) {
    errors.push("FRONTEND-RECEIPT-MISSING: submodules");
  } else {
    const expected = [...SUBMODULES].sort();
    const recorded = Object.keys(receipt.submodules).sort();
    if (JSON.stringify(recorded) !== JSON.stringify(expected)) {
      errors.push(
        `FRONTEND-RECEIPT-MISSING: submodules must bind exactly ${expected.join(", ")}`,
      );
    }
    for (const relative of SUBMODULES) {
      const record = receipt.submodules[relative];
      if (!record || typeof record !== "object") {
        errors.push(`FRONTEND-RECEIPT-MISSING: submodule ${relative}`);
        continue;
      }
      if (record.path !== relative || !isSafeRelativePath(record.path)) {
        errors.push(
          `FRONTEND-RECEIPT-PATH: submodule ${relative} path must be ${relative}`,
        );
      }
      if (!SHA1.test(record.head ?? "") || !SHA1.test(record.gitlink ?? "")) {
        errors.push(
          `FRONTEND-RECEIPT-INVALID: submodule ${relative} head/gitlink must be 40-hex commits`,
        );
        continue;
      }
      let actual;
      try {
        actual = readSubmodulePin(root, relative);
      } catch (error) {
        errors.push(error.message);
        continue;
      }
      if (actual.head !== record.head) {
        errors.push(
          `FRONTEND-SUBMODULE-HEAD: ${relative} HEAD ${actual.head} != verified ${record.head}`,
        );
      }
      if (actual.gitlink !== record.head) {
        if (!pending || actual.gitlink !== record.gitlink) {
          errors.push(
            pending
              ? `FRONTEND-SUBMODULE-GITLINK: ${relative} parent gitlink ${actual.gitlink} is neither verified HEAD ${record.head} nor recorded pending base ${record.gitlink}`
              : `FRONTEND-SUBMODULE-GITLINK: ${relative} parent gitlink ${actual.gitlink} != verified HEAD ${record.head}; commit the submodule pin first (only local post-bump may use --pending)`,
          );
        }
      }
    }
  }

  if (
    !receipt.lockfiles ||
    typeof receipt.lockfiles !== "object" ||
    Array.isArray(receipt.lockfiles)
  ) {
    errors.push("FRONTEND-RECEIPT-MISSING: lockfiles");
  } else {
    const expected = [...LOCKFILES].sort();
    const recorded = Object.keys(receipt.lockfiles).sort();
    if (JSON.stringify(recorded) !== JSON.stringify(expected)) {
      errors.push(
        `FRONTEND-RECEIPT-MISSING: lockfiles must bind exactly ${expected.join(", ")}`,
      );
    }
    for (const relative of LOCKFILES) {
      const record = receipt.lockfiles[relative];
      if (!record || !SHA256.test(record.sha256 ?? "")) {
        errors.push(
          `FRONTEND-RECEIPT-INVALID: lockfile ${relative} needs a sha256 digest`,
        );
        continue;
      }
      const file = relativePath(root, relative);
      if (!existsSync(file)) {
        errors.push(`FRONTEND-LOCKFILE-MISSING: ${relative}`);
      } else if (sha256(readFileSync(file)) !== record.sha256) {
        errors.push(
          `FRONTEND-LOCKFILE-MISMATCH: ${relative} changed since verification`,
        );
      }
    }
  }

  const word = receipt.artifacts?.word;
  if (!word || typeof word !== "object") {
    errors.push("FRONTEND-RECEIPT-MISSING: artifacts.word");
  } else if (word.path !== WORD_DOTM_PATH || !isSafeRelativePath(word.path)) {
    errors.push(
      `FRONTEND-RECEIPT-PATH: word artifact path must be ${WORD_DOTM_PATH}`,
    );
  } else if (
    !SHA256.test(word.sha256 ?? "") ||
    !Number.isInteger(word.size) ||
    word.size < 0
  ) {
    errors.push("FRONTEND-RECEIPT-INVALID: word artifact digest/size");
  } else {
    const file = relativePath(root, WORD_DOTM_PATH);
    if (!existsSync(file)) {
      errors.push(`FRONTEND-ASSET-MISSING: ${WORD_DOTM_PATH}`);
    } else {
      const contents = readFileSync(file);
      if (sha256(contents) !== word.sha256 || contents.length !== word.size) {
        errors.push(
          `FRONTEND-ASSET-MISMATCH: ${WORD_DOTM_PATH} changed since verification`,
        );
      }
    }
  }

  const wps = receipt.artifacts?.wps;
  if (!wps || typeof wps !== "object") {
    errors.push("FRONTEND-RECEIPT-MISSING: artifacts.wps");
  } else if (
    !isSafeRelativePath(wps.path) ||
    path.posix.dirname(wps.path) !== WPS_BUNDLE_ROOT
  ) {
    errors.push(
      `FRONTEND-RECEIPT-PATH: WPS artifact path must be under ${WPS_BUNDLE_ROOT}/`,
    );
  } else if (
    !SHA256.test(wps.sha256 ?? "") ||
    !Number.isInteger(wps.files) ||
    wps.files < 0 ||
    !Number.isInteger(wps.bytes) ||
    wps.bytes < 0
  ) {
    errors.push("FRONTEND-RECEIPT-INVALID: WPS artifact digest/size");
  } else {
    const dir = relativePath(root, wps.path);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      errors.push(`FRONTEND-ASSET-MISSING: ${wps.path}`);
    } else {
      const digest = hashDirectory(dir);
      if (
        digest.sha256 !== wps.sha256 ||
        digest.files !== wps.files ||
        digest.bytes !== wps.bytes
      ) {
        errors.push(
          `FRONTEND-ASSET-MISMATCH: ${wps.path} changed since verification`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function main(argv = process.argv.slice(2), options = {}) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "Usage: node scripts/frontendReceipt.mjs --verify [--pending] [--root <dir>]\n",
    );
    return 0;
  }
  let root = options.root ?? ROOT;
  let verify = false;
  let pending = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--verify") {
      verify = true;
    } else if (argument === "--pending") {
      pending = true;
    } else if (argument === "--root") {
      const value = argv[index + 1];
      if (!value) {
        process.stderr.write("FRONTEND-RECEIPT-ARGS: --root needs a directory\n");
        return 2;
      }
      root = path.resolve(value);
      index += 1;
    } else {
      process.stderr.write(
        `FRONTEND-RECEIPT-ARGS: unknown argument ${argument}\n`,
      );
      return 2;
    }
  }
  if (!verify) {
    process.stderr.write("FRONTEND-RECEIPT-ARGS: --verify is required\n");
    return 2;
  }
  const result = verifyFrontendReceipt({ root, pending });
  if (result.ok) {
    process.stdout.write(
      `Frontend verification receipt OK: ${FRONTEND_RECEIPT_PATH}\n`,
    );
    return 0;
  }
  for (const error of result.errors) process.stderr.write(`${error}\n`);
  return 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
