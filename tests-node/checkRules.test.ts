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
  "package.json",
  ".github/workflows/ci.yml",
  ".githooks/pre-commit",
  ".githooks/commit-msg",
  "scripts/runPreCommit.mjs",
  "scripts/checkCommitMessage.mjs",
  "scripts/checkRules.mjs",
  "scripts/checkProofs.mjs",
  "scripts/checkPrTemplate.mjs",
  "scripts/checkHistory.mjs",
  "scripts/verifyCommitRange.mjs",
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
  const root = mkdtempSync(path.join(tmpdir(), "banyan-rules-"));
  for (const relative of FIXTURE_FILES) {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(ROOT, relative), target);
  }
  return root;
}

function runCli(script: string, root: string) {
  return spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", script), "--root", root],
    {
      stdio: "ignore",
    },
  ).status;
}

describe("rule registry (S0 bootstrap)", function () {
  this.timeout(20000);

  it("passes on the checked-in registry and a copied clean fixture", function () {
    const fixture = makeFixture();
    try {
      assert.equal(runCli("checkRules.mjs", fixture), 0);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("fails when AGENTS.md declares a rule that is missing from the registry", function () {
    const fixture = makeFixture();
    try {
      const agents = readFileSync(path.join(fixture, "AGENTS.md"), "utf8");
      writeFileSync(
        path.join(fixture, "AGENTS.md"),
        agents.replace("- **R3**", "- **R9**"),
      );
      assert.equal(runCli("checkRules.mjs", fixture), 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("fails when an enforced rule points at an unknown check", function () {
    const fixture = makeFixture();
    try {
      const rulesPath = path.join(fixture, "agent/rules.json");
      const rules = JSON.parse(readFileSync(rulesPath, "utf8"));
      const meta = rules.rules.find(
        (rule: { id: string }) => rule.id === "R-M1",
      );
      meta.enforcedBy[0].run = ["check:does-not-exist"];
      writeFileSync(rulesPath, `${JSON.stringify(rules, null, 2)}\n`);
      assert.equal(runCli("checkRules.mjs", fixture), 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("fails when an enforced entry is not wired in the repository", function () {
    const fixture = makeFixture();
    try {
      const rulesPath = path.join(fixture, "agent/rules.json");
      const rules = JSON.parse(readFileSync(rulesPath, "utf8"));
      const meta = rules.rules.find(
        (rule: { id: string }) => rule.id === "R-M1",
      );
      meta.enforcedBy[0].entry = ["ci:verify-range"];
      writeFileSync(rulesPath, `${JSON.stringify(rules, null, 2)}\n`);
      const manifestPath = path.join(fixture, "agent/check-manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const check = manifest.checks.find(
        (item: { id: string }) => item.id === "check:rules",
      );
      check.entries.push("ci:verify-range");
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      assert.equal(runCli("checkRules.mjs", fixture), 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("rejects conditional entries, swallowed failures and extra hook lines", function () {
    const mutations: Array<(root: string) => void> = [
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "      - name: Run Lint\n        run: pnpm run lint:check",
            "      - name: Run Lint\n        if: github.event_name == 'push'\n        run: pnpm run lint:check",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "      - name: Run Lint\n        run: pnpm run lint:check",
            "      - name: Run Lint\n        run: pnpm run lint:check\n        continue-on-error: true",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "      - name: Check commit messages in range\n        if: steps.range.outputs.mode != 'rewrite'",
            "      - name: Check commit messages in range\n        if: github.event_name == 'push'",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "      - name: Check release-line history\n        if: steps.range.outputs.mode != 'rewrite'\n        run: pnpm check:history",
            "      - name: Check release-line history\n        run: pnpm check:history",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "      - name: Check commit messages in range\n        if: steps.range.outputs.mode != 'rewrite'\n        run: pnpm check:commits",
            "      - name: Check commit messages in range\n        if: steps.range.outputs.mode != 'rewrite'\n        continue-on-error: true\n        run: pnpm check:commits",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".githooks/pre-commit");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "node scripts/runPreCommit.mjs",
            "echo skip\nexit 0\nnode scripts/runPreCommit.mjs",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "      - name: Run Lint\n        run: pnpm run lint:check",
            "      - name: Run Lint\n        run: pnpm run lint:check\n        if: github.event_name == 'push'",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "  lint:\n    runs-on: ubuntu-24.04",
            "  lint:\n    if: github.event_name == 'push'\n    runs-on: ubuntu-24.04",
          ),
        );
      },
      (root) => {
        const file = path.join(root, ".github/workflows/ci.yml");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text
            .replace(
              "      - name: Run Lint\n        run: pnpm run lint:check\n",
              "",
            )
            .replace(
              "      - name: Run Build\n        run: pnpm run build",
              "      - name: Run Build\n        run: pnpm run build\n      - name: Fake\n        run: pnpm run lint:check",
            ),
        );
      },
      (root) => {
        const file = path.join(root, ".githooks/pre-commit");
        const text = readFileSync(file, "utf8");
        writeFileSync(
          file,
          text.replace(
            "node scripts/runPreCommit.mjs",
            "node scripts/runPreCommit.mjs || true",
          ),
        );
      },
    ];
    for (const mutate of mutations) {
      const fixture = makeFixture();
      try {
        mutate(fixture);
        assert.equal(runCli("checkRules.mjs", fixture), 1);
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    }
  });

  it("accepts ordinary CI step renames", async function () {
    const { validateRuleRegistry } = await import("../scripts/checkRules.mjs");
    const fixture = makeFixture();
    try {
      const file = path.join(fixture, ".github/workflows/ci.yml");
      const text = readFileSync(file, "utf8")
        .replace("- name: Run Lint", "- name: Linted")
        .replace(
          "- name: Check commit messages in range",
          "- name: Commit message lint",
        )
        .replace(
          "- name: Check release-line history",
          "- name: Release history",
        );
      writeFileSync(file, text);
      assert.deepEqual(validateRuleRegistry(fixture), []);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("rejects echo package entries, reordered lint chains and inexact hooks", async function () {
    const { validateRuleRegistry } = await import("../scripts/checkRules.mjs");
    for (const name of [
      "check:commits",
      "check:history",
      "verify:commit-range",
      "check:verify-range",
      "check:rules",
    ]) {
      const fixture = makeFixture();
      try {
        const file = path.join(fixture, "package.json");
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        pkg.scripts[name] = "echo ok";
        writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
        assert.isAbove(validateRuleRegistry(fixture).length, 0, name);
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    }
    const mutations: Array<(root: string) => void> = [
      (root) => {
        const file = path.join(root, "package.json");
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        pkg.scripts["lint:check"] = pkg.scripts["lint:check"].replace(
          "pnpm check:rules && pnpm check:proofs && pnpm check:pr-template",
          "pnpm check:pr-template && pnpm check:proofs && pnpm check:rules",
        );
        writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
      },
      (root) => {
        const file = path.join(root, "package.json");
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        pkg.scripts["lint:check"] = "echo ok";
        writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
      },
      (root) => {
        const file = path.join(root, ".githooks/commit-msg");
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace(" --staged", ""),
        );
      },
    ];
    for (const mutate of mutations) {
      const fixture = makeFixture();
      try {
        mutate(fixture);
        assert.isAbove(validateRuleRegistry(fixture).length, 0);
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    }
  });

  it("fails when the generated matrix is stale", function () {
    const fixture = makeFixture();
    try {
      const maintenancePath = path.join(fixture, "docs/AGENTS_MAINTENANCE.md");
      const maintenance = readFileSync(maintenancePath, "utf8");
      writeFileSync(
        maintenancePath,
        maintenance.replace("| R1 |", "| R1-stale |"),
      );
      assert.equal(runCli("checkRules.mjs", fixture), 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("parses AGENTS rule ids and keeps alias samples static", async function () {
    const module = await import("../scripts/checkRules.mjs");
    assert.deepEqual(
      module.parseAgentsRuleIds("- **R1** a\n- **R-M1** b\n- **not-a-rule** c"),
      ["R1", "R-M1"],
    );
    const checks = new Map([
      ["check:rules", { command: ["pnpm", "check:rules"] }],
    ]);
    assert.equal(module.resolveRunCommand(["check:rules"], checks).ok, true);
    assert.equal(
      module.resolveRunCommand(["check:release", "--tag"], checks).ok,
      false,
    );
  });
});
