import { assert } from "chai";
import { execFileSync, spawnSync } from "node:child_process";
import {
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
const CURRENT_VERSION = "0.6.0-beta.3";
const SCRIPT = path.join(ROOT, "scripts/checkCommitMessage.mjs");

async function loadMessageModule() {
  return import("../scripts/checkCommitMessage.mjs");
}

function readFixtureRows() {
  const file = path.join(ROOT, "tests-node/fixtures/commits/bad-messages.tsv");
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [id, message, expectedRule, expectedStderr] = line.split("\t");
      return {
        id,
        message: message.replaceAll("\\n", "\n"),
        expectedRule,
        expectedStderr,
      };
    });
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-commit-msg-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Banyan Test"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "0.6.0" }),
  );
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "src/old.ts"), "old\n");
  writeFileSync(path.join(dir, "src/deleted.ts"), "deleted\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "chore: init"]);
  return dir;
}

function runChecker(dir: string, args: string[]) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args, "--root", dir], {
    encoding: "utf8",
  });
  assert.isString(result.stdout, String(result.stderr));
  return { status: result.status, json: JSON.parse(result.stdout) };
}

function writeMessage(dir: string, name: string, text: string) {
  const file = path.join(dir, name);
  writeFileSync(file, text);
  return file;
}

describe("commit message linter (CM-1..CM-9)", function () {
  this.timeout(20000);

  it("rejects each frozen bad message with its fixed rule and stderr", async function () {
    const { checkMessage } = await loadMessageModule();
    const rows = readFixtureRows();
    assert.lengthOf(rows, 6);
    for (const row of rows) {
      const violations = checkMessage(row.message, {
        currentVersion: CURRENT_VERSION,
      });
      assert.isTrue(
        violations.some(
          (violation: { rule: string; message: string }) =>
            violation.message === row.expectedStderr,
        ),
        `${row.id} expected ${row.expectedStderr}, got ${JSON.stringify(violations)}`,
      );
    }
  });

  it("accepts a bullet-body conventional commit", async function () {
    const { checkMessage } = await loadMessageModule();
    const violations = checkMessage(
      "feat(editor): add the item editor\n\n- open the dialog\n- keep the row order",
      { currentVersion: CURRENT_VERSION },
    );
    assert.deepEqual(violations, []);
  });

  it("accepts the release commit without a body", async function () {
    const { checkMessage } = await loadMessageModule();
    const violations = checkMessage("chore(publish): release v0.6.0-beta.3", {
      currentVersion: CURRENT_VERSION,
    });
    assert.deepEqual(violations, []);
  });

  it("rejects agent attribution and fixup! messages even with an allow-style env var", async function () {
    const { checkMessage } = await loadMessageModule();
    const previous = process.env.BANYAN_ALLOW_FIXUP;
    process.env.BANYAN_ALLOW_FIXUP = "1";
    try {
      const fixup = checkMessage("fixup! feat: add a thing", {
        currentVersion: CURRENT_VERSION,
      });
      assert.deepEqual(
        fixup.map((violation: { rule: string }) => violation.rule),
        ["CM-6"],
      );
      const attribution = checkMessage(
        "feat: add a thing\n\n- implement it\n- Co-authored-by: Claude <noreply@anthropic.com>",
        { currentVersion: CURRENT_VERSION },
      );
      assert.isTrue(
        attribution.some(
          (violation: { rule: string }) => violation.rule === "CM-4",
        ),
      );
    } finally {
      if (previous === undefined) delete process.env.BANYAN_ALLOW_FIXUP;
      else process.env.BANYAN_ALLOW_FIXUP = previous;
    }
  });

  it("enforces CM-9 for staged src changes and accepts evidence or n/a", async function () {
    const { checkMessage } = await loadMessageModule();
    const noEvidence = checkMessage(
      "feat(editor): add the item editor\n\n- open the dialog",
      {
        currentVersion: CURRENT_VERSION,
        stagedFiles: ["src/dialogs/itemEditorDialog.ts"],
      },
    );
    assert.isTrue(
      noEvidence.some(
        (violation: { rule: string }) => violation.rule === "CM-9",
      ),
    );
    assert.deepEqual(
      noEvidence
        .filter((violation: { rule: string }) => violation.rule === "CM-9")
        .map((violation: { message: string }) => violation.message),
      [
        "CM-9: commits touching src/** or addon/** need a 'Verification' section",
      ],
    );
    const invalid = checkMessage(
      "feat(editor): add the item editor\n\n- open the dialog\n\nVerification\nnot evidence",
      {
        currentVersion: CURRENT_VERSION,
        stagedFiles: ["src/dialogs/itemEditorDialog.ts"],
      },
    );
    assert.deepEqual(
      invalid.map((violation: { message: string }) => violation.message),
      ["CM-9: Verification needs a '- ' evidence line or 'n/a -- <reason>'"],
    );
    const withEvidence = checkMessage(
      "feat(editor): add the item editor\n\n- open the dialog\n\n## Verification\n- pnpm test:node",
      {
        currentVersion: CURRENT_VERSION,
        stagedFiles: ["src/dialogs/itemEditorDialog.ts"],
      },
    );
    assert.deepEqual(withEvidence, []);
    const waived = checkMessage(
      "feat(editor): add the item editor\n\n- open the dialog\n\n## Verification: n/a -- docs only",
      {
        currentVersion: CURRENT_VERSION,
        stagedFiles: ["src/dialogs/itemEditorDialog.ts"],
      },
    );
    assert.deepEqual(waived, []);
  });

  it("flags future plugin versions and leaves dependency versions alone", async function () {
    const { checkMessage } = await loadMessageModule();
    const has = (message: string, rule: string) =>
      checkMessage(message, { currentVersion: CURRENT_VERSION }).some(
        (violation: { rule: string }) => violation.rule === rule,
      );

    for (const message of [
      "feat(x): prepare v0.7.0",
      "docs: Banyan 0.7.0",
      "feat: prepare Banyan v0.7.0",
      "build: bump pnpm 10.24.0\n\n- prepare v10.24.0",
    ]) {
      assert.isTrue(has(message, "CM-5"), message);
    }
    for (const message of [
      "build: bump pnpm 10.24.0\n\n- keep the toolchain pinned",
      "build: bump zotero-plugin-toolkit 5.2.0\n\n- track the new toolkit",
      "chore(deps): upgrade zotero-plugin-toolkit to 5.2.0\n\n- 5.2.0 drops the legacy fallback",
      "docs: Banyan 0.5.0 notes\n\n- describe the earlier release",
    ]) {
      assert.isFalse(has(message, "CM-5"), message);
    }
  });

  it("accepts plain Verification after comment cleanup and legacy ## Verification", async function () {
    const { checkMessage } = await loadMessageModule();
    for (const heading of [
      "Verification",
      "## Verification",
      "Verification: n/a -- docs only",
      "## Verification: n/a -- docs only",
    ]) {
      const section = heading.includes(": n/a")
        ? heading
        : `${heading}\n- pnpm test:node`;
      const violations = checkMessage(
        `feat(editor): add the item editor\n\n- open the dialog\n\n${section}\n\n# Please enter the commit message`,
        {
          currentVersion: CURRENT_VERSION,
          stagedFiles: ["src/dialogs/itemEditorDialog.ts"],
        },
      );
      assert.deepEqual(violations, [], heading);
    }
  });

  it("requires CM-9 when deleted or renamed code paths are reported", async function () {
    const { checkMessage } = await loadMessageModule();
    for (const changedFiles of [
      ["src/deleted.ts"],
      ["src/moved.ts", "docs/moved.ts"],
    ]) {
      const violations = checkMessage(
        "feat: move code\n\n- update the module",
        { currentVersion: CURRENT_VERSION, changedFiles },
      );
      assert.isTrue(
        violations.some(
          (violation: { rule: string }) => violation.rule === "CM-9",
        ),
        changedFiles.join(","),
      );
    }
  });

  it("reads commit-time paths and version from the index", function () {
    const dir = makeRepo();
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "fixture", version: "0.7.0" }),
      );
      mkdirSync(path.join(dir, "docs"));
      git(dir, ["mv", "src/old.ts", "docs/old.ts"]);
      git(dir, ["rm", "-q", "src/deleted.ts"]);
      git(dir, ["add", "package.json"]);
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "fixture", version: "0.8.0" }),
      );

      const verified = writeMessage(
        dir,
        "verified.txt",
        "feat: prepare v0.7.0\n\n- move the code\n\nVerification\n- pnpm test:node",
      );
      const passed = runChecker(dir, [
        "--file",
        verified,
        "--staged",
        "--json",
      ]);
      assert.equal(passed.status, 0, JSON.stringify(passed.json));
      assert.equal(passed.json.ok, true);

      const future = writeMessage(
        dir,
        "future.txt",
        "feat: prepare v0.7.5\n\n- move the code\n\nVerification\n- pnpm test:node",
      );
      const flagged = runChecker(dir, ["--file", future, "--staged", "--json"]);
      assert.equal(flagged.status, 1);
      assert.isTrue(
        flagged.json.violations.some(
          (violation: { rule: string }) => violation.rule === "CM-5",
        ),
      );

      const unverified = writeMessage(
        dir,
        "unverified.txt",
        "feat: move the code\n\n- no verification",
      );
      const missing = runChecker(dir, [
        "--file",
        unverified,
        "--staged",
        "--json",
      ]);
      assert.equal(missing.status, 1);
      assert.isTrue(
        missing.json.violations.some(
          (violation: { rule: string }) => violation.rule === "CM-9",
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads changed paths and version from each commit SHA in a range", function () {
    const dir = makeRepo();
    try {
      mkdirSync(path.join(dir, "docs"));
      git(dir, ["mv", "src/old.ts", "docs/old.ts"]);
      git(dir, ["rm", "-q", "src/deleted.ts"]);
      git(dir, [
        "commit",
        "-q",
        "-m",
        "feat: prepare v0.7.0\n\n- move and remove code",
      ]);
      const target = git(dir, ["rev-parse", "HEAD"]).trim();
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "fixture", version: "0.8.0" }),
      );
      git(dir, ["add", "package.json"]);
      git(dir, [
        "commit",
        "-q",
        "-m",
        "chore: bump fixture version\n\n- move the head ahead",
      ]);
      const result = runChecker(dir, [
        "--range",
        `${target}^..${target}`,
        "--json",
      ]);
      assert.equal(result.status, 1);
      const rules = result.json.violations.map(
        (violation: { rule: string }) => violation.rule,
      );
      assert.include(rules, "CM-5");
      assert.include(rules, "CM-9");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an empty --range instead of passing zero commits", function () {
    const dir = makeRepo();
    try {
      const parent = git(dir, ["rev-parse", "HEAD"]).trim();
      writeFileSync(path.join(dir, "src/deleted.ts"), "two\n");
      git(dir, ["commit", "-q", "-am", "feat: child"]);
      const child = git(dir, ["rev-parse", "HEAD"]).trim();
      for (const range of [`${parent}..${parent}`, `${child}..${parent}`]) {
        const result = spawnSync(
          process.execPath,
          [SCRIPT, "--range", range, "--root", dir, "--json"],
          { encoding: "utf8" },
        );
        assert.equal(result.status, 2, range);
        assert.match(String(result.stderr), /RANGE-EMPTY/, range);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
