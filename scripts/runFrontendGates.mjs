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

  Usage: node scripts/runFrontendGates.mjs
  Env:   ALLOW_SKIP_WORD_GATE=1  skip the Word gate when Word cannot run.
         SKIP_WPS_LIVE=1         run only the static WPS gate (no WPS host).
*/
import { execSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wpsRepoDir = path.join(rootDir, "integrations", "Banyan-for-WPS");
const wordRepoDir = path.join(rootDir, "integrations", "Banyan-for-Word-VBA");
const wordGateScript = path.join(wordRepoDir, "test", "Verify-Release.ps1");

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

function quoteArg(argument) {
  return /[\\s"]/u.test(argument) ? `"${argument.replaceAll(`"`, `\\"`)}"` : argument;
}

function run(command, args, cwd) {
  log(`$ ${command} ${args.join(" ")}`);
  // npm/powershell are .cmd shims on Windows: resolve through the shell.
  execSync([command, ...args].map(quoteArg).join(" "), {
    cwd,
    stdio: "inherit",
    shell: true,
  });
}

async function runWpsGate() {
  const packagePath = path.join(wpsRepoDir, "package.json");
  if (!(await exists(packagePath))) {
    throw new Error(`WPS submodule is not checked out: ${wpsRepoDir}`);
  }
  const pkg = JSON.parse(await readFile(packagePath, "utf8"));
  if (!pkg.scripts?.["verify:release"]) {
    throw new Error(
      "Banyan-for-WPS has no `verify:release` script; add the release gate first.",
    );
  }
  // The live suite needs a real WPS host; CI and non-Windows machines set
  // SKIP_WPS_LIVE=1 and fall back to the static gate.
  const args = ["run", "verify:release"];
  if (process.env.SKIP_WPS_LIVE === "1") {
    log("WPS live suite skipped (SKIP_WPS_LIVE=1): static bundle gate only.");
  } else {
    args.push("--", "--live");
  }
  run("npm", args, wpsRepoDir);
  log("WPS release gate passed.");
}

async function runWordGate() {
  if (!(await exists(wordGateScript))) {
    throw new Error(
      "Banyan-for-Word-VBA has no test/Verify-Release.ps1; add the release gate first.",
    );
  }
  if (process.platform !== "win32") {
    if (process.env.ALLOW_SKIP_WORD_GATE === "1") {
      log(
        "Word release gate skipped: not Windows (ALLOW_SKIP_WORD_GATE=1). The committed dotm is still checked structurally by verify:integrations; run test/Verify-Release.ps1 on a Windows release machine.",
      );
      return;
    }
    throw new Error(
      "Word release gate needs Windows + Word. Run it on the release machine, or set ALLOW_SKIP_WORD_GATE=1 for CI.",
    );
  }
  run(
    "powershell",
    ["-ExecutionPolicy", "Bypass", "-File", wordGateScript],
    wordRepoDir,
  );
  log("Word release gate passed.");
}

async function main() {
  await runWpsGate();
  await runWordGate();
  log("All front-end release gates passed.");
}

main().catch((error) => {
  console.error(
    `[verify:frontends] Failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
