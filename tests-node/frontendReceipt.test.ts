import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WPS_SUBMODULE = "integrations/Banyan-for-WPS";
const WORD_SUBMODULE = "integrations/Banyan-for-Word-VBA";
const FIXED_NOW = "2026-01-02T03:04:05.000Z";

type GateCall = { command: string; args: string[]; cwd: string };

type Fixture = {
  root: string;
  wpsDir: string;
  wordDir: string;
  wpsHead: string;
  wordHead: string;
  receiptPath: string;
  dotmPath: string;
  wpsBundleDir: string;
  lockfilePath: string;
  wpsLockfilePath: string;
};

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function initGitRepo(directory: string): void {
  mkdirSync(directory, { recursive: true });
  git(directory, ["init"]);
  git(directory, ["config", "user.name", "Banyan Test"]);
  git(directory, ["config", "user.email", "banyan@example.invalid"]);
  git(directory, ["config", "commit.gpgsign", "false"]);
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function commitAll(cwd: string, message: string): string {
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]).trim();
}

function makeFixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), "banyan-frontend-"));
  initGitRepo(root);
  writeJson(path.join(root, "package.json"), {
    name: "fixture",
    version: "0.0.1",
  });
  writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeJson(path.join(root, "agent", "release-whitelist.json"), { version: 1 });

  const wpsDir = path.join(root, "integrations", "Banyan-for-WPS");
  initGitRepo(wpsDir);
  writeJson(path.join(wpsDir, "package.json"), {
    name: "banyan-for-wps",
    version: "1.2.3",
    scripts: { "verify:release": "node verify.js" },
  });
  writeFileSync(
    path.join(wpsDir, "package-lock.json"),
    '{"lockfileVersion":3}\n',
  );
  const wpsHead = commitAll(wpsDir, "chore: wps fixture");

  const wordDir = path.join(root, "integrations", "Banyan-for-Word-VBA");
  initGitRepo(wordDir);
  mkdirSync(path.join(wordDir, "test"), { recursive: true });
  writeFileSync(path.join(wordDir, "test", "Verify-Release.ps1"), "exit 0\n");
  writeFileSync(path.join(wordDir, "Banyan.dotm"), "dotm fixture\n");
  writeFileSync(path.join(wordDir, "Ribbon.xml"), "<customUI/>\n");
  const wordHead = commitAll(wordDir, "chore: word fixture");

  git(root, [
    "add",
    "package.json",
    "pnpm-lock.yaml",
    "agent/release-whitelist.json",
  ]);
  git(root, [
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${wpsHead},${WPS_SUBMODULE}`,
  ]);
  git(root, [
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${wordHead},${WORD_SUBMODULE}`,
  ]);
  git(root, ["commit", "-m", "chore: parent fixture"]);

  const integrationRoot = path.join(root, "addon", "content", "integration");
  const dotmPath = path.join(integrationRoot, "Word", "Banyan.dotm");
  mkdirSync(path.dirname(dotmPath), { recursive: true });
  writeFileSync(dotmPath, "dotm fixture\n");
  const wpsBundleDir = path.join(integrationRoot, "WPS", "Banyan_1.2.3");
  mkdirSync(path.join(wpsBundleDir, "ui"), { recursive: true });
  writeFileSync(path.join(wpsBundleDir, "index.html"), "<html>wps</html>\n");
  writeFileSync(
    path.join(wpsBundleDir, "ui", "preference.html"),
    "<html>pref</html>\n",
  );
  writeJson(path.join(integrationRoot, "integration-manifest.json"), {
    schemaVersion: 1,
  });

  return {
    root,
    wpsDir,
    wordDir,
    wpsHead,
    wordHead,
    receiptPath: path.join(root, "agent", "frontend-verification.json"),
    dotmPath,
    wpsBundleDir,
    lockfilePath: path.join(root, "pnpm-lock.yaml"),
    wpsLockfilePath: path.join(wpsDir, "package-lock.json"),
  };
}

async function withFixture(
  callback: (fixture: Fixture) => Promise<void> | void,
): Promise<void> {
  const fixture = makeFixture();
  try {
    await callback(fixture);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

function makeRunner(options: { fail?: (call: GateCall) => boolean } = {}) {
  const calls: GateCall[] = [];
  const runner = (
    command: string,
    args: string[],
    context: { cwd: string },
  ) => {
    const call = { command, args: [...args], cwd: context.cwd };
    calls.push(call);
    return { status: options.fail?.(call) ? 1 : 0 };
  };
  return { calls, runner };
}

async function runFull(
  fixture: Fixture,
  options: {
    env?: Record<string, string | undefined>;
    platform?: string;
    runner?: ReturnType<typeof makeRunner>["runner"];
    now?: () => number;
  } = {},
) {
  const { runFrontendGates } = await import("../scripts/runFrontendGates.mjs");
  return runFrontendGates({
    root: fixture.root,
    full: true,
    env: options.env ?? {},
    platform: options.platform ?? "win32",
    runner: options.runner ?? makeRunner().runner,
    now: options.now ?? (() => Date.parse(FIXED_NOW)),
  });
}

describe("frontend release verification receipt", function () {
  this.timeout(30000);

  it("writes the full receipt only after verify:integrations and both live gates", async function () {
    await withFixture(async (fixture) => {
      const { calls, runner } = makeRunner();
      const result = await runFull(fixture, { runner });

      assert.equal(result.full, true);
      assert.equal(calls.length, 4);
      assert.deepEqual(calls[0], {
        command: "node",
        args: ["scripts/verifyIntegrations.mjs"],
        cwd: fixture.root,
      });
      assert.deepEqual(calls[1], {
        command: "npm",
        args: ["run", "verify:release", "--", "--live"],
        cwd: fixture.wpsDir,
      });
      assert.deepEqual(calls[2], {
        command: "powershell",
        args: [
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          path.join(fixture.wordDir, "test", "Verify-Release.ps1"),
        ],
        cwd: fixture.wordDir,
      });
      assert.deepEqual(calls[3], {
        command: "node",
        args: ["scripts/verifyIntegrations.mjs"],
        cwd: fixture.root,
      });

      const raw = readFileSync(fixture.receiptPath, "utf8");
      const receipt = JSON.parse(raw);
      assert.deepEqual(result.receipt, receipt);
      assert.equal(receipt.schemaVersion, 1);
      assert.equal(receipt.gateVersion, 1);
      assert.equal(receipt.mode, "full");
      assert.deepEqual(receipt.gates, { word: "live", wps: "live" });
      assert.equal(receipt.verifiedAt, FIXED_NOW);
      assert.deepEqual(receipt.submodules[WPS_SUBMODULE], {
        path: WPS_SUBMODULE,
        head: fixture.wpsHead,
        gitlink: fixture.wpsHead,
      });
      assert.deepEqual(receipt.submodules[WORD_SUBMODULE], {
        path: WORD_SUBMODULE,
        head: fixture.wordHead,
        gitlink: fixture.wordHead,
      });
      assert.equal(
        receipt.artifacts.word.path,
        "addon/content/integration/Word/Banyan.dotm",
      );
      assert.equal(receipt.artifacts.word.size, "dotm fixture\n".length);
      assert.match(receipt.artifacts.word.sha256, /^[0-9a-f]{64}$/);
      assert.equal(
        receipt.artifacts.wps.path,
        "addon/content/integration/WPS/Banyan_1.2.3",
      );
      assert.equal(receipt.artifacts.wps.files, 2);
      assert.match(receipt.artifacts.wps.sha256, /^[0-9a-f]{64}$/);
      assert.deepEqual(Object.keys(receipt.lockfiles).sort(), [
        `${WPS_SUBMODULE}/package-lock.json`,
        "pnpm-lock.yaml",
      ]);
      assert.match(
        receipt.lockfiles["pnpm-lock.yaml"].sha256,
        /^[0-9a-f]{64}$/,
      );
      assert.ok(!raw.includes(fixture.root));
      assert.ok(!raw.includes(fixture.wpsDir));
      assert.ok(!raw.includes(fixture.wordDir));
      assert.ok(!raw.includes("\\"));

      const { verifyFrontendReceipt } =
        await import("../scripts/frontendReceipt.mjs");
      assert.deepEqual(verifyFrontendReceipt({ root: fixture.root }), {
        ok: true,
        errors: [],
      });
    });
  });

  it("accepts a pending clean submodule HEAD and its committed gitlink, but rejects another pin", async function () {
    await withFixture(async (fixture) => {
      writeFileSync(path.join(fixture.wpsDir, "new-gate.txt"), "new\n");
      const pendingHead = commitAll(fixture.wpsDir, "chore: advance WPS");
      assert.notEqual(pendingHead, fixture.wpsHead);

      const { receipt } = await runFull(fixture);
      assert.equal(receipt.submodules[WPS_SUBMODULE].head, pendingHead);
      assert.equal(receipt.submodules[WPS_SUBMODULE].gitlink, fixture.wpsHead);

      const { verifyFrontendReceipt } =
        await import("../scripts/frontendReceipt.mjs");
      const strictPending = verifyFrontendReceipt({ root: fixture.root });
      assert.equal(strictPending.ok, false);
      assert.match(
        strictPending.errors.join("\n"),
        /FRONTEND-SUBMODULE-GITLINK/,
      );
      assert.equal(
        verifyFrontendReceipt({ root: fixture.root, pending: true }).ok,
        true,
      );

      git(fixture.root, [
        "update-index",
        "--cacheinfo",
        `160000,${pendingHead},${WPS_SUBMODULE}`,
      ]);
      git(fixture.root, ["commit", "-m", "chore: pin WPS"]);
      assert.equal(verifyFrontendReceipt({ root: fixture.root }).ok, true);

      git(fixture.root, [
        "update-index",
        "--cacheinfo",
        `160000,${fixture.wordHead},${WPS_SUBMODULE}`,
      ]);
      git(fixture.root, ["commit", "-m", "chore: wrong pin"]);
      const mismatch = verifyFrontendReceipt({
        root: fixture.root,
        pending: true,
      });
      assert.equal(mismatch.ok, false);
      assert.match(mismatch.errors.join("\n"), /FRONTEND-SUBMODULE-GITLINK/);
    });
  });

  it("never writes a receipt on static or skipped paths", async function () {
    await withFixture(async (fixture) => {
      const { runFrontendGates } =
        await import("../scripts/runFrontendGates.mjs");
      const staticRun = makeRunner();
      const result = await runFrontendGates({
        root: fixture.root,
        full: false,
        env: { SKIP_WPS_LIVE: "1", ALLOW_SKIP_WORD_GATE: "1" },
        platform: "linux",
        runner: staticRun.runner,
      });
      assert.equal(result.full, false);
      assert.equal(result.receipt, null);
      assert.equal(staticRun.calls.length, 1);
      assert.deepEqual(staticRun.calls[0], {
        command: "npm",
        args: ["run", "verify:release"],
        cwd: fixture.wpsDir,
      });
      assert.equal(existsSync(fixture.receiptPath), false);

      const skippedRun = makeRunner();
      await assert.rejects(
        runFull(fixture, {
          env: { SKIP_WPS_LIVE: "1" },
          runner: skippedRun.runner,
        }),
        /--full requires live Word and WPS gates/,
      );
      await assert.rejects(
        runFull(fixture, {
          env: { ALLOW_SKIP_WORD_GATE: "1" },
          runner: skippedRun.runner,
        }),
        /--full requires live Word and WPS gates/,
      );
      await assert.rejects(
        runFull(fixture, { platform: "linux", runner: skippedRun.runner }),
        /--full requires Windows \+ Word/,
      );
      assert.equal(skippedRun.calls.length, 0);
      assert.equal(existsSync(fixture.receiptPath), false);
    });
  });

  it("withholds the receipt when a gate fails, post verification fails or inputs change", async function () {
    await withFixture(async (fixture) => {
      const wpsFailure = makeRunner({
        fail: (call) => call.command === "npm",
      });
      await assert.rejects(
        runFull(fixture, { runner: wpsFailure.runner }),
        /WPS live release gate failed/,
      );
      assert.equal(existsSync(fixture.receiptPath), false);

      const wordFailure = makeRunner({
        fail: (call) => call.command === "powershell",
      });
      await assert.rejects(
        runFull(fixture, { runner: wordFailure.runner }),
        /Word release gate failed/,
      );
      assert.equal(existsSync(fixture.receiptPath), false);

      let verifyCalls = 0;
      const postVerifyFailure = (command: string, args: string[]) => {
        if (
          command === "node" &&
          args[0] === "scripts/verifyIntegrations.mjs"
        ) {
          verifyCalls += 1;
          return { status: verifyCalls === 2 ? 1 : 0 };
        }
        return { status: 0 };
      };
      await assert.rejects(
        runFull(fixture, { runner: postVerifyFailure }),
        /verify:integrations \(post\) failed/,
      );
      assert.equal(existsSync(fixture.receiptPath), false);

      // Mutate an input last so the earlier negative cases still see a clean
      // fixture without rebuilding the git repositories each time.
      const mutatingRunner = (command: string, args: string[]) => {
        if (command === "npm" && args.includes("--live")) {
          writeFileSync(
            path.join(fixture.wpsBundleDir, "index.html"),
            "<html>changed</html>\n",
          );
        }
        return { status: 0 };
      };
      await assert.rejects(
        runFull(fixture, { runner: mutatingRunner }),
        /changed bundled assets, lockfiles or submodule pins/,
      );
      assert.equal(existsSync(fixture.receiptPath), false);
    });
  });

  it("rejects missing, invalid, static, mis-versioned, untimed or local-path receipts", async function () {
    await withFixture(async (fixture) => {
      const { verifyFrontendReceipt } =
        await import("../scripts/frontendReceipt.mjs");
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-RECEIPT-MISSING/,
      );

      await runFull(fixture);
      const validRaw = readFileSync(fixture.receiptPath, "utf8");
      const valid = JSON.parse(validRaw);

      const check = (
        mutate: (receipt: Record<string, any>) => void,
        pattern: RegExp,
      ) => {
        const receipt = structuredClone(valid);
        mutate(receipt);
        writeFileSync(
          fixture.receiptPath,
          `${JSON.stringify(receipt, null, 2)}\n`,
        );
        const result = verifyFrontendReceipt({ root: fixture.root });
        assert.equal(result.ok, false, JSON.stringify(result));
        assert.match(result.errors.join("\n"), pattern);
      };

      check((receipt) => {
        receipt.mode = "static";
      }, /FRONTEND-RECEIPT-MODE/);
      check((receipt) => {
        receipt.gates.word = "skipped";
      }, /FRONTEND-RECEIPT-MODE/);
      check((receipt) => {
        receipt.gateVersion = 0;
      }, /FRONTEND-RECEIPT-VERSION/);
      check((receipt) => {
        receipt.schemaVersion = 2;
      }, /FRONTEND-RECEIPT-VERSION/);
      check((receipt) => {
        receipt.verifiedAt = "2026-01-02 03:04:05";
      }, /FRONTEND-RECEIPT-TIME/);
      check((receipt) => {
        receipt.artifacts.word.path = path.join(
          fixture.root,
          "addon/content/integration/Word/Banyan.dotm",
        );
      }, /FRONTEND-RECEIPT-PATH/);
      check((receipt) => {
        receipt.artifacts.wps.path = "../outside";
      }, /FRONTEND-RECEIPT-PATH/);
      check((receipt) => {
        receipt.submodules[WPS_SUBMODULE].path = "C:/local/path";
      }, /FRONTEND-RECEIPT-PATH/);

      writeFileSync(fixture.receiptPath, "{not json");
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-RECEIPT-INVALID/,
      );
      rmSync(fixture.receiptPath);
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-RECEIPT-MISSING/,
      );

      writeFileSync(fixture.receiptPath, validRaw);
      assert.deepEqual(verifyFrontendReceipt({ root: fixture.root }), {
        ok: true,
        errors: [],
      });
    });
  });

  it("rejects stale asset content, lockfiles, dirty submodules and drifted HEADs", async function () {
    await withFixture(async (fixture) => {
      await runFull(fixture);
      const { verifyFrontendReceipt } =
        await import("../scripts/frontendReceipt.mjs");
      assert.equal(verifyFrontendReceipt({ root: fixture.root }).ok, true);

      const originalDotm = readFileSync(fixture.dotmPath);
      writeFileSync(fixture.dotmPath, "tampered dotm\n");
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-ASSET-MISMATCH/,
      );
      writeFileSync(fixture.dotmPath, originalDotm);

      const wpsPage = path.join(fixture.wpsBundleDir, "index.html");
      const originalPage = readFileSync(wpsPage);
      writeFileSync(wpsPage, "<html>tampered</html>\n");
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-ASSET-MISMATCH/,
      );
      writeFileSync(wpsPage, originalPage);

      const extraPage = path.join(fixture.wpsBundleDir, "extra.html");
      writeFileSync(extraPage, "<html>extra</html>\n");
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-ASSET-MISMATCH/,
      );
      rmSync(extraPage);

      const originalLockfile = readFileSync(fixture.lockfilePath);
      writeFileSync(fixture.lockfilePath, "lockfileVersion: '9.1'\n");
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-LOCKFILE-MISMATCH: pnpm-lock.yaml/,
      );
      writeFileSync(fixture.lockfilePath, originalLockfile);

      const originalWpsLockfile = readFileSync(fixture.wpsLockfilePath);
      writeFileSync(fixture.wpsLockfilePath, '{"lockfileVersion":4}\n');
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-LOCKFILE-MISMATCH: integrations\/Banyan-for-WPS\/package-lock.json/,
      );
      writeFileSync(fixture.wpsLockfilePath, originalWpsLockfile);

      const dirtyFile = path.join(fixture.wpsDir, "untracked.txt");
      writeFileSync(dirtyFile, "dirty\n");
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-SUBMODULE-DIRTY/,
      );
      rmSync(dirtyFile);

      git(fixture.wpsDir, ["commit", "--allow-empty", "-m", "chore: drift"]);
      assert.match(
        verifyFrontendReceipt({ root: fixture.root }).errors.join("\n"),
        /FRONTEND-SUBMODULE-HEAD/,
      );
    });
  });

  it("rejects an uninitialized WPS submodule instead of reading the parent HEAD", async function () {
    await withFixture(async (fixture) => {
      await runFull(fixture);
      const { verifyFrontendReceipt } =
        await import("../scripts/frontendReceipt.mjs");
      rmSync(fixture.wpsDir, { recursive: true, force: true });
      mkdirSync(fixture.wpsDir, { recursive: true });
      const uninitialized = verifyFrontendReceipt({ root: fixture.root });
      assert.equal(uninitialized.ok, false);
      assert.match(
        uninitialized.errors.join("\n"),
        /FRONTEND-SUBMODULE-UNINITIALIZED/,
      );

      rmSync(fixture.receiptPath);
      await assert.rejects(
        runFull(fixture),
        /FRONTEND-SUBMODULE-UNINITIALIZED/,
      );
      assert.equal(existsSync(fixture.receiptPath), false);
    });
  });

  it("routes the receipt and gate CLIs without running real front-end gates", async function () {
    const receiptScript = path.join(ROOT, "scripts", "frontendReceipt.mjs");
    const gatesScript = path.join(ROOT, "scripts", "runFrontendGates.mjs");

    const helpReceipt = spawnSync(process.execPath, [receiptScript, "--help"], {
      encoding: "utf8",
    });
    assert.equal(helpReceipt.status, 0);
    assert.match(helpReceipt.stdout, /--verify/);
    assert.match(helpReceipt.stdout, /--pending/);

    const missingVerify = spawnSync(process.execPath, [receiptScript], {
      encoding: "utf8",
    });
    assert.equal(missingVerify.status, 2);
    assert.match(missingVerify.stderr, /--verify is required/);

    const unknownReceipt = spawnSync(
      process.execPath,
      [receiptScript, "--verify", "--nope"],
      { encoding: "utf8" },
    );
    assert.equal(unknownReceipt.status, 2);
    assert.match(unknownReceipt.stderr, /unknown argument/);

    const helpGates = spawnSync(process.execPath, [gatesScript, "--help"], {
      encoding: "utf8",
    });
    assert.equal(helpGates.status, 0);
    assert.match(helpGates.stdout, /--full/);

    const unknownGates = spawnSync(process.execPath, [gatesScript, "--nope"], {
      encoding: "utf8",
    });
    assert.equal(unknownGates.status, 2);
    assert.match(unknownGates.stderr, /unknown argument/);

    await withFixture(async (fixture) => {
      const missing = spawnSync(
        process.execPath,
        [receiptScript, "--verify", "--root", fixture.root],
        { encoding: "utf8" },
      );
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /FRONTEND-RECEIPT-MISSING/);

      writeFileSync(path.join(fixture.wpsDir, "pending.txt"), "pending\n");
      const pendingHead = commitAll(fixture.wpsDir, "chore: pending WPS");
      const { main } = await import("../scripts/runFrontendGates.mjs");
      const { runner } = makeRunner();
      const code = await main(["--full"], {
        root: fixture.root,
        env: {},
        platform: "win32",
        runner,
        now: () => Date.parse(FIXED_NOW),
      });
      assert.equal(code, 0);

      const strict = spawnSync(
        process.execPath,
        [receiptScript, "--verify", "--root", fixture.root],
        { encoding: "utf8" },
      );
      assert.equal(strict.status, 1);
      assert.match(strict.stderr, /FRONTEND-SUBMODULE-GITLINK/);

      const pending = spawnSync(
        process.execPath,
        [receiptScript, "--verify", "--pending", "--root", fixture.root],
        { encoding: "utf8" },
      );
      assert.equal(pending.status, 0, pending.stderr);
      assert.match(pending.stdout, /receipt OK/);

      git(fixture.root, [
        "update-index",
        "--cacheinfo",
        `160000,${pendingHead},${WPS_SUBMODULE}`,
      ]);
      git(fixture.root, ["commit", "-m", "chore: pin pending WPS"]);
      const committed = spawnSync(
        process.execPath,
        [receiptScript, "--verify", "--root", fixture.root],
        { encoding: "utf8" },
      );
      assert.equal(committed.status, 0, committed.stderr);
      assert.match(committed.stdout, /receipt OK/);
    });
  });

  it("wires full evidence into release prep, the local bump execute step and CI without overwrite", function () {
    const pkg = JSON.parse(
      readFileSync(path.join(ROOT, "package.json"), "utf8"),
    );
    const prepare: string = pkg.scripts["release:prepare"];
    assert.ok(prepare.includes("pnpm check:release --preflight"));
    assert.ok(prepare.includes("pnpm verify:frontends --full"));
    assert.ok(!prepare.includes("verify:frontends -- --full"));

    const postbump: string = pkg.scripts["release:postbump"];
    const steps = [
      "pnpm integrations:build",
      "pnpm verify:integrations",
      "node scripts/frontendReceipt.mjs --verify --pending",
      "pnpm build",
      "pnpm check:release --preflight --strict",
    ];
    let previous = -1;
    for (const step of steps) {
      const index = postbump.indexOf(step);
      assert.ok(index > previous, `${step} should follow the previous step`);
      previous = index;
    }
    assert.ok(postbump.endsWith("&& pnpm check:release --preflight --strict"));

    const config = readFileSync(
      path.join(ROOT, "zotero-plugin.config.ts"),
      "utf8",
    );
    assert.match(
      config,
      /execute:\s*isCI\s*\?\s*"pnpm verify:prod"\s*:\s*"pnpm release:postbump"/,
    );

    const workflow = readFileSync(
      path.join(ROOT, ".github/workflows/release.yml"),
      "utf8",
    );
    const checkCommand =
      'pnpm check:release --tag "$GITHUB_REF_NAME" --deps --submodules';
    assert.equal(workflow.split("pnpm check:release").length - 1, 1);
    assert.ok(workflow.includes(checkCommand));
    assert.ok(
      !workflow.includes(
        'pnpm check:release --tag "$GITHUB_REF_NAME" --submodules',
      ),
    );
    assert.ok(workflow.includes("node scripts/frontendReceipt.mjs --verify"));
    assert.ok(!workflow.includes("--pending"));
    const checkIndex = workflow.indexOf(checkCommand);
    assert.ok(workflow.indexOf("name: Build integration add-ins") < checkIndex);
    assert.ok(workflow.indexOf("name: Verify integration bundle") < checkIndex);
    assert.ok(
      checkIndex < workflow.indexOf("name: Verify front-end release gates"),
    );
    assert.ok(!workflow.includes("gh release delete"));
    assert.ok(!workflow.includes("gh release view"));
    assert.ok(workflow.includes("gh api --paginate"));
    assert.ok(workflow.includes("repos/${GITHUB_REPOSITORY}/releases"));
    assert.ok(workflow.includes("grep -Fxq"));
    assert.ok(workflow.includes("Failed to list existing GitHub Releases"));
    assert.ok(workflow.includes('ALLOW_SKIP_WORD_GATE: "1"'));
    assert.ok(workflow.includes('SKIP_WPS_LIVE: "1"'));
    assert.ok(workflow.includes("pnpm verify:prod"));

    const whitelist = JSON.parse(
      readFileSync(path.join(ROOT, "agent", "release-whitelist.json"), "utf8"),
    );
    assert.ok(
      whitelist.releaseCommit.includes("agent/frontend-verification.json"),
    );
    assert.ok(
      whitelist.preflightAllowed.includes("agent/frontend-verification.json"),
    );
  });
});
