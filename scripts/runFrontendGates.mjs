#!/usr/bin/env node
/*
  Run each front-end submodule's own release gate before Banyan builds or tags.

  - WPS: `npm run verify:release` inside integrations/Banyan-for-WPS. The
    static bundle checks run anywhere; `--live` additionally runs the real WPS
    suite, so CI and machines without WPS set SKIP_WPS_LIVE=1.
  - Word: `test/Verify-Release.ps1` inside integrations/Banyan-for-Word-VBA.
    It needs Windows + Word(VBE), so it runs on the release machine only; CI
    sets ALLOW_SKIP_WORD_GATE=1 and the committed dotm is verified structurally
    by `pnpm verify:integrations` instead. Skipping without that opt-in fails.

  `--full` is the release acceptance: it refuses any skip switch, requires
  Windows + Word and the real WPS live suite, runs verify:integrations before
  and after the gates, verifies that assets, lockfiles and submodule pins did
  not change, and writes agent/frontend-verification.json only after both gates
  succeed. Static/skip paths never write a success receipt.

  Usage: node scripts/runFrontendGates.mjs [--full]
  Env:   ALLOW_SKIP_WORD_GATE=1  skip the Word gate when Word cannot run (not allowed with --full).
         SKIP_WPS_LIVE=1         run only the static WPS gate (not allowed with --full).
*/
import { spawnSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  collectFrontendFacts,
  createFrontendReceipt,
  FRONTEND_RECEIPT_PATH,
  writeFrontendReceipt,
} from "./frontendReceipt.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function log(message) {
  console.log(`[verify:frontends] ${message}`);
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function defaultRunner(command, args, context) {
  return spawnSync(command, args, {
    cwd: context.cwd,
    env: context.env,
    stdio: "inherit",
    shell: true,
  });
}

function runChecked(runner, command, args, context, label) {
  log(`$ ${command} ${args.join(" ")}`);
  const result = runner(command, args, context);
  if (result?.error) throw result.error;
  if ((result?.status ?? 1) !== 0) {
    throw new Error(`${label} failed (exit ${result?.status ?? 1})`);
  }
}

async function runWpsGate({ root, env, runner, full }) {
  const wpsRepoDir = path.join(root, "integrations", "Banyan-for-WPS");
  const packagePath = path.join(wpsRepoDir, "package.json");
  if (!(await exists(packagePath))) {
    throw new Error("WPS submodule is not checked out: integrations/Banyan-for-WPS");
  }
  const pkg = JSON.parse(await readFile(packagePath, "utf8"));
  if (!pkg.scripts?.["verify:release"]) {
    throw new Error(
      "Banyan-for-WPS has no `verify:release` script; add the release gate first.",
    );
  }
  const skipLive = env.SKIP_WPS_LIVE === "1";
  if (skipLive && full) {
    throw new Error(
      "--full requires the real WPS live suite; unset SKIP_WPS_LIVE.",
    );
  }
  const args = ["run", "verify:release"];
  if (skipLive) {
    log("WPS live suite skipped (SKIP_WPS_LIVE=1): static bundle gate only.");
  } else {
    args.push("--", "--live");
  }
  runChecked(
    runner,
    "npm",
    args,
    { cwd: wpsRepoDir, env },
    skipLive ? "WPS release gate" : "WPS live release gate",
  );
  log(
    skipLive
      ? "WPS static release gate passed."
      : "WPS live release gate passed.",
  );
}

async function runWordGate({ root, env, platform, runner, full }) {
  const wordRepoDir = path.join(root, "integrations", "Banyan-for-Word-VBA");
  const wordGateScript = path.join(wordRepoDir, "test", "Verify-Release.ps1");
  if (!(await exists(wordGateScript))) {
    throw new Error(
      "Banyan-for-Word-VBA has no test/Verify-Release.ps1; add the release gate first.",
    );
  }
  if (platform !== "win32") {
    if (full) {
      throw new Error(
        "--full requires the real Windows Word release gate; non-Windows is not accepted.",
      );
    }
    if (env.ALLOW_SKIP_WORD_GATE === "1") {
      log(
        "Word release gate skipped: not Windows (ALLOW_SKIP_WORD_GATE=1). The committed dotm is still checked structurally by verify:integrations; run test/Verify-Release.ps1 on a Windows release machine.",
      );
      return;
    }
    throw new Error(
      "Word release gate needs Windows + Word. Run it on the release machine, or set ALLOW_SKIP_WORD_GATE=1 for CI.",
    );
  }
  if (full && env.ALLOW_SKIP_WORD_GATE === "1") {
    throw new Error(
      "--full requires the real Word gate; unset ALLOW_SKIP_WORD_GATE.",
    );
  }
  runChecked(
    runner,
    "powershell",
    ["-ExecutionPolicy", "Bypass", "-File", wordGateScript],
    { cwd: wordRepoDir, env },
    "Word release gate",
  );
  log("Word release gate passed.");
}

async function runVerifyIntegrations({ root, env, runner, phase }) {
  log(`Checking integration bundle before/after gates (${phase}).`);
  runChecked(
    runner,
    "node",
    ["scripts/verifyIntegrations.mjs"],
    { cwd: root, env },
    `verify:integrations (${phase})`,
  );
}

export function parseFrontendGateArgs(argv = []) {
  const unknown = argv.filter(
    (argument) => !["--full", "--help", "-h"].includes(argument),
  );
  if (unknown.length > 0) {
    return { error: `unknown argument: ${unknown[0]}` };
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    return { help: true };
  }
  return { full: argv.includes("--full") };
}

export async function runFrontendGates({
  root = rootDir,
  full = false,
  env = process.env,
  platform = process.platform,
  runner = defaultRunner,
  now = () => Date.now(),
} = {}) {
  if (full) {
    if (env.SKIP_WPS_LIVE === "1" || env.ALLOW_SKIP_WORD_GATE === "1") {
      throw new Error(
        "--full requires live Word and WPS gates; unset SKIP_WPS_LIVE and ALLOW_SKIP_WORD_GATE.",
      );
    }
    if (platform !== "win32") {
      throw new Error("--full requires Windows + Word and a real WPS host.");
    }

    await runVerifyIntegrations({ root, env, runner, phase: "pre" });
    const before = collectFrontendFacts({ root });
    await runWpsGate({ root, env, runner, full: true });
    await runWordGate({ root, env, platform, runner, full: true });
    await runVerifyIntegrations({ root, env, runner, phase: "post" });
    const after = collectFrontendFacts({ root });
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      throw new Error(
        "front-end gates changed bundled assets, lockfiles or submodule pins; refusing to write a verification receipt.",
      );
    }

    const receipt = createFrontendReceipt({
      root,
      verifiedAt: new Date(now()).toISOString(),
      facts: after,
    });
    writeFrontendReceipt({ root, receipt });
    log(`Wrote ${FRONTEND_RECEIPT_PATH}.`);
    log("All front-end full release gates passed.");
    return { full: true, receipt };
  }

  await runWpsGate({ root, env, runner, full: false });
  await runWordGate({ root, env, platform, runner, full: false });
  log("All front-end release gates passed.");
  return { full: false, receipt: null };
}

export async function main(argv = process.argv.slice(2), options = {}) {
  const parsed = parseFrontendGateArgs(argv);
  if (parsed.error) {
    console.error(`[verify:frontends] ${parsed.error}`);
    return 2;
  }
  if (parsed.help) {
    console.log(
      "Usage: node scripts/runFrontendGates.mjs [--full]\n" +
        "  --full  require Windows Word + WPS live, check verify:integrations before/after, and write agent/frontend-verification.json\n",
    );
    return 0;
  }
  try {
    await runFrontendGates({ ...options, full: parsed.full });
    return 0;
  } catch (error) {
    console.error(
      `[verify:frontends] Failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().then((code) => {
    process.exitCode = code;
  });
}
