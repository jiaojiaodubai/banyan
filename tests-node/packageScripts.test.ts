import { assert } from "chai";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runScript(script: string) {
  return spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", script), "--help"],
    {
      cwd: ROOT,
      stdio: "ignore",
    },
  ).status;
}

describe("S0 bootstrap package scripts", function () {
  this.timeout(20000);

  it("wires check:rules and check:proofs into lint:check", function () {
    const pkg = JSON.parse(
      readFileSync(path.join(ROOT, "package.json"), "utf8"),
    );
    assert.equal(pkg.scripts["check:rules"], "node scripts/checkRules.mjs");
    assert.equal(pkg.scripts["check:proofs"], "node scripts/checkProofs.mjs");
    assert.equal(
      pkg.scripts["check:commit-msg"],
      "node scripts/checkCommitMessage.mjs",
    );
    assert.equal(pkg.scripts["check:history"], "node scripts/checkHistory.mjs");
    assert.equal(
      pkg.scripts["check:pr-template"],
      "node scripts/checkPrTemplate.mjs",
    );
    assert.equal(
      pkg.scripts["check:release"],
      "node scripts/checkReleaseMaterials.mjs",
    );
    assert.equal(
      pkg.scripts["gen:rule-matrix"],
      "node scripts/genRuleMatrix.mjs --write",
    );
    assert.include(pkg.scripts["build"], "pnpm gen:i10n");
    assert.include(pkg.scripts["lint:check"], "pnpm check:rules");
    assert.include(pkg.scripts["lint:check"], "pnpm check:proofs");
    assert.include(pkg.scripts["lint:check"], "pnpm check:pr-template");
    assert.include(pkg.scripts["lint:check"], "pnpm check:generated");
    assert.include(pkg.scripts["lint:check"], "pnpm check:privacy");
    assert.equal(pkg.scripts["check:todos"], "node scripts/checkTodos.mjs");
    assert.equal(
      pkg.scripts["feature:new"],
      "node scripts/featureSpec.mjs new",
    );
    assert.equal(
      pkg.scripts["check:feature"],
      "node scripts/featureSpec.mjs check",
    );
    assert.include(pkg.scripts["lint:check"].split(" && "), "pnpm check:todos");
  });

  it("ships every S0 file the scripts and tests reference", function () {
    for (const relative of [
      "agent/rules.json",
      "agent/check-manifest.json",
      "agent/check-aliases.json",
      "agent/check-proofs.json",
      "agent/schema/rules.schema.json",
      "agent/schema/proofs.schema.json",
      "scripts/checkRules.mjs",
      "scripts/checkProofs.mjs",
      "scripts/genRuleMatrix.mjs",
      "scripts/checkCommitMessage.mjs",
      "scripts/checkHistory.mjs",
      "scripts/checkPrTemplate.mjs",
      "scripts/checkReleaseMaterials.mjs",
      "scripts/checkPrivacyPatterns.mjs",
      "scripts/checkToolchainAssets.mjs",
      "scripts/checkHooks.mjs",
      "scripts/runPreCommit.mjs",
      "scripts/runPrePush.mjs",
      "scripts/authorize.mjs",
      "scripts/ciCommitRange.mjs",
      "scripts/verifyCommitRange.mjs",
      "tests-node/ciRange.test.ts",
      "tests-node/verifyCommitRange.test.ts",
      "scripts/auditHooks.mjs",
      "tests-node/prePush.test.ts",
      "tests-node/authorize.test.ts",
      ".githooks/post-commit",
      ".githooks/post-rewrite",
      "tests-node/privacyPatterns.test.ts",
      "tests-node/hookAudit.test.ts",
      "tests-node/preCommit.test.ts",
      "tests-node/generatedArtifacts.test.ts",
      "agent/release-whitelist.json",
      "agent/changelog-types.json",
      "agent/release-config.json",
      "tests-node/fixtures/release/outdated-current-ne-wanted.json",
      ".githooks/commit-msg",
      ".github/pull_request_template.md",
      "tests-node/fixtures/commits/bad-messages.tsv",
      "tests-node/checkRules.test.ts",
      "tests-node/checkProofs.test.ts",
      "tests-node/commitMessage.test.ts",
      "tests-node/checkHistory.test.ts",
      "tests-node/prTemplate.test.ts",
    ]) {
      assert.isTrue(
        existsSync(path.join(ROOT, relative)),
        `${relative} should exist`,
      );
    }
  });

  it("exposes --help on both registry checks", function () {
    assert.equal(runScript("checkRules.mjs"), 0);
    assert.equal(runScript("checkProofs.mjs"), 0);
  });
});
