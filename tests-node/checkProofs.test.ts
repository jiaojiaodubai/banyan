import { assert } from "chai";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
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
const FIXTURE_FILES = [
  "AGENTS.md",
  "agent/rules.json",
  "agent/check-manifest.json",
  "agent/check-aliases.json",
  "agent/check-proofs.json",
  "agent/schema/rules.schema.json",
  "agent/schema/proofs.schema.json",
  "docs/AGENTS_MAINTENANCE.md",
  "tests-node/checkRules.test.ts",
  "tests-node/checkProofs.test.ts",
  "tests-node/commitMessage.test.ts",
  "tests-node/checkHistory.test.ts",
  "tests-node/prTemplate.test.ts",
  "tests-node/preCommit.test.ts",
  "tests-node/verifyCommitRange.test.ts",
];

function makeFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "banyan-proofs-"));
  for (const relative of FIXTURE_FILES) {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(ROOT, relative), target);
  }
  return root;
}

function runCli(root: string) {
  return spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "checkProofs.mjs"), "--root", root],
    {
      stdio: "ignore",
    },
  ).status;
}

describe("proof ledger (S0 bootstrap)", function () {
  this.timeout(20000);

  it("passes on the checked-in proof ledger and a copied clean fixture", function () {
    const fixture = makeFixture();
    try {
      assert.equal(runCli(fixture), 0);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("fails when a self-test proof points at a missing test file", function () {
    const fixture = makeFixture();
    try {
      rmSync(path.join(fixture, "tests-node/checkRules.test.ts"));
      assert.equal(runCli(fixture), 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("fails when a self-test expects a non-zero exit", function () {
    const fixture = makeFixture();
    try {
      const proofsPath = path.join(fixture, "agent/check-proofs.json");
      const ledger = JSON.parse(readFileSync(proofsPath, "utf8"));
      ledger.proofs[0].expected.exit = 1;
      writeFileSync(proofsPath, `${JSON.stringify(ledger, null, 2)}\n`);
      assert.equal(runCli(fixture), 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("fails when the ledger contains an orphan proof", function () {
    const fixture = makeFixture();
    try {
      const proofsPath = path.join(fixture, "agent/check-proofs.json");
      const ledger = JSON.parse(readFileSync(proofsPath, "utf8"));
      ledger.proofs.push({
        id: "orphan",
        type: "selfTest",
        test: "tests-node/checkProofs.test.ts",
        expected: { exit: 0 },
      });
      writeFileSync(proofsPath, `${JSON.stringify(ledger, null, 2)}\n`);
      assert.equal(runCli(fixture), 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
