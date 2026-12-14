import { assert } from "chai";
import { execFileSync } from "node:child_process";
import {
  cpSync,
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
import { REQUIRED_GATE_COMMANDS } from "../scripts/auditHooks.mjs";
import { cleanGitEnv } from "../scripts/lib/hookPaths.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ZERO = "0000000000000000000000000000000000000000";

async function loadAuditModule() {
  return import("../scripts/auditHooks.mjs");
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: cleanGitEnv(),
  }).trim();
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-hook-audit-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "Banyan Test"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, ["add", "a.txt"]);
  git(dir, ["commit", "-m", "chore: init"]);
  const sha = git(dir, ["rev-parse", "HEAD"]);
  const tree = git(dir, ["show", "-s", "--format=%T", sha]);
  return { dir, sha, tree };
}

function makeLinkedRepo() {
  const base = mkdtempSync(path.join(tmpdir(), "banyan-hook-linked-"));
  const main = path.join(base, "main");
  mkdirSync(main);
  git(main, ["init"]);
  git(main, ["config", "user.name", "Banyan Test"]);
  git(main, ["config", "user.email", "banyan@example.invalid"]);
  writeFileSync(path.join(main, "a.txt"), "a\n");
  git(main, ["add", "a.txt"]);
  git(main, ["commit", "-m", "chore: init"]);
  const linked = path.join(base, "linked");
  git(main, ["worktree", "add", "-b", "linked-fixture", linked]);
  const sha = git(main, ["rev-parse", "HEAD"]);
  const tree = git(main, ["show", "-s", "--format=%T", sha]);
  return { base, main, linked, sha, tree };
}

function readAudit(dir: string) {
  const file = path.join(dir, ".git", "banyan", "audit.log");
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe("hook audit and WIP markers (D4)", function () {
  this.timeout(30000);

  it("records verified markers and clears them after the commit", async function () {
    const { auditCommit } = await loadAuditModule();
    const { writeVerifiedMarker } = await import("../scripts/runPreCommit.mjs");
    const { dir, sha, tree } = makeRepo();
    try {
      writeVerifiedMarker({
        root: dir,
        tree,
        commands: REQUIRED_GATE_COMMANDS,
      });
      const result = auditCommit(dir, sha);
      assert.equal(result.precommit, "verified");
      assert.isFalse(
        existsSync(path.join(dir, ".git", "banyan", "markers", `${tree}.json`)),
      );
      assert.equal(readAudit(dir).at(-1).precommit, "verified");
      assert.equal(readAudit(dir).at(-1).evidenceScope, "tree");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records a missing marker as precommit:false", async function () {
    const { auditCommit } = await loadAuditModule();
    const { dir, sha } = makeRepo();
    try {
      assert.equal(auditCommit(dir, sha).precommit, "false");
      assert.isFalse(existsSync(path.join(dir, ".git", "banyan", "markers")));
      assert.equal(readAudit(dir).at(-1).precommit, "false");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects legacy or incomplete verified markers", async function () {
    const { auditCommit } = await loadAuditModule();
    const { dir, sha, tree } = makeRepo();
    try {
      const marker = path.join(
        dir,
        ".git",
        "banyan",
        "markers",
        `${tree}.json`,
      );
      mkdirSync(path.dirname(marker), { recursive: true });
      const complete = {
        version: 2,
        kind: "verified",
        result: "verified",
        tree,
        stagedTree: tree,
        measuredTree: tree,
        time: new Date().toISOString(),
        cmds: REQUIRED_GATE_COMMANDS,
      };
      for (const incomplete of [
        { result: "verified", tree, cmds: REQUIRED_GATE_COMMANDS },
        { ...complete, version: 1 },
        { ...complete, kind: "legacy" },
        { ...complete, cmds: REQUIRED_GATE_COMMANDS.slice(0, 4) },
        { ...complete, stagedTree: "foreign-tree" },
        { ...complete, measuredTree: "foreign-tree" },
        { ...complete, time: "not-a-date" },
      ]) {
        writeFileSync(marker, JSON.stringify(incomplete));
        assert.notEqual(auditCommit(dir, sha).precommit, "verified");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("binds a WIP tree marker to the commit and reports it", async function () {
    const { auditCommit, reportAudit } = await loadAuditModule();
    const { writeWipMarker } = await import("../scripts/runPreCommit.mjs");
    const { dir, sha, tree } = makeRepo();
    try {
      writeWipMarker({ root: dir, tree, reason: "local spike" });
      assert.equal(auditCommit(dir, sha).precommit, "wip");
      assert.isTrue(
        existsSync(
          path.join(dir, ".git", "banyan", "wip", "commits", `${sha}.json`),
        ),
      );
      const report = reportAudit(dir);
      assert.equal(report.wip, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records old/new rewrite pairs", async function () {
    const { auditRewrite, reportAudit } = await loadAuditModule();
    const { dir, sha } = makeRepo();
    try {
      auditRewrite(dir, `${sha} ${sha}\n`);
      const report = reportAudit(dir);
      assert.equal(report.rewrites, 1);
      assert.equal(report.entries.at(-1).old, sha);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps historical audit entries readable without evidenceScope", async function () {
    const { reportAudit } = await loadAuditModule();
    const { dir } = makeRepo();
    try {
      const log = path.join(dir, ".git", "banyan", "audit.log");
      mkdirSync(path.dirname(log), { recursive: true });
      writeFileSync(
        log,
        `${JSON.stringify({
          sha: "old-sha",
          tree: "old-tree",
          precommit: "verified",
          ts: new Date().toISOString(),
        })}\n`,
      );
      const report = reportAudit(dir);
      assert.equal(report.total, 1);
      assert.equal(report.verified, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects WIP commits and stale markers on push", async function () {
    const { auditCommit } = await loadAuditModule();
    const { writeWipMarker } = await import("../scripts/runPreCommit.mjs");
    const { wipViolations } = await import("../scripts/runReleasePush.mjs");
    const { dir, sha, tree } = makeRepo();
    try {
      writeWipMarker({ root: dir, tree, reason: "local spike" });
      auditCommit(dir, sha);
      const line = `refs/heads/feature ${sha} refs/heads/feature ${ZERO}\n`;
      assert.match(wipViolations(line, dir).join("\n"), /WIP-UNVERIFIED/);
      writeFileSync(
        path.join(dir, ".git", "banyan", "wip", "commits", `${sha}.json`),
        JSON.stringify({ sha, tree: "bad" }),
      );
      assert.match(wipViolations(line, dir).join("\n"), /WIP-STALE/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps checkout-pending markers separate in linked worktrees", async function () {
    const { auditCommit } = await loadAuditModule();
    const { writeVerifiedMarker } = await import("../scripts/runPreCommit.mjs");
    const { base, main, linked, sha, tree } = makeLinkedRepo();
    try {
      writeVerifiedMarker({
        root: main,
        tree,
        commands: REQUIRED_GATE_COMMANDS,
      });
      writeVerifiedMarker({
        root: linked,
        tree,
        commands: REQUIRED_GATE_COMMANDS,
      });
      const mainMarker = path.join(
        main,
        ".git",
        "banyan",
        "markers",
        `${tree}.json`,
      );
      const linkedGitDir = git(linked, ["rev-parse", "--absolute-git-dir"]);
      const linkedMarker = path.join(
        linkedGitDir,
        "banyan",
        "markers",
        `${tree}.json`,
      );
      assert.notEqual(mainMarker, linkedMarker);
      assert.isTrue(existsSync(mainMarker));
      assert.isTrue(existsSync(linkedMarker));

      assert.equal(auditCommit(main, sha).precommit, "verified");
      assert.isFalse(existsSync(mainMarker));
      assert.isTrue(existsSync(linkedMarker));
      assert.equal(auditCommit(linked, sha).precommit, "verified");
      assert.isFalse(existsSync(linkedMarker));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("shares committed WIP records by SHA across worktrees", async function () {
    const { auditCommit } = await loadAuditModule();
    const { writeWipMarker } = await import("../scripts/runPreCommit.mjs");
    const { wipViolations } = await import("../scripts/runReleasePush.mjs");
    const { base, main, linked, sha, tree } = makeLinkedRepo();
    try {
      writeWipMarker({ root: linked, tree, reason: "linked spike" });
      assert.equal(auditCommit(linked, sha).precommit, "wip");
      assert.isTrue(
        existsSync(
          path.join(main, ".git", "banyan", "wip", "commits", `${sha}.json`),
        ),
      );
      const line = `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`;
      assert.match(wipViolations(line, main).join("\n"), /WIP-UNVERIFIED/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("does not reuse an old verified marker for a same-tree WIP retry", async function () {
    const { auditCommit } = await loadAuditModule();
    const { writeVerifiedMarker, writeWipMarker } =
      await import("../scripts/runPreCommit.mjs");
    const { dir, sha, tree } = makeRepo();
    try {
      writeVerifiedMarker({
        root: dir,
        tree,
        commands: REQUIRED_GATE_COMMANDS,
      });
      writeWipMarker({ root: dir, tree, reason: "retry as WIP" });
      assert.isFalse(
        existsSync(path.join(dir, ".git", "banyan", "markers", `${tree}.json`)),
      );
      assert.isTrue(
        existsSync(
          path.join(dir, ".git", "banyan", "wip", "trees", `${tree}.json`),
        ),
      );
      assert.equal(auditCommit(dir, sha).precommit, "wip");
      assert.isTrue(
        existsSync(
          path.join(dir, ".git", "banyan", "wip", "commits", `${sha}.json`),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not mark conflicting or stale pending evidence as verified", async function () {
    const { auditCommit } = await loadAuditModule();
    const { writeVerifiedMarker } = await import("../scripts/runPreCommit.mjs");
    const { dir, sha, tree } = makeRepo();
    try {
      writeVerifiedMarker({
        root: dir,
        tree,
        commands: REQUIRED_GATE_COMMANDS,
      });
      mkdirSync(path.join(dir, ".git", "banyan", "wip", "trees"), {
        recursive: true,
      });
      writeFileSync(
        path.join(dir, ".git", "banyan", "wip", "trees", `${tree}.json`),
        JSON.stringify({ tree, reason: "conflicting marker" }),
      );
      const conflict = auditCommit(dir, sha);
      assert.notEqual(conflict.precommit, "verified");
      assert.equal(conflict.precommit, "false");
      assert.isTrue(
        existsSync(
          path.join(dir, ".git", "banyan", "wip", "commits", `${sha}.json`),
        ),
      );

      const second = makeRepo();
      try {
        mkdirSync(path.join(second.dir, ".git", "banyan", "markers"), {
          recursive: true,
        });
        writeFileSync(
          path.join(
            second.dir,
            ".git",
            "banyan",
            "markers",
            `${second.tree}.json`,
          ),
          JSON.stringify({
            result: "verified",
            tree: "foreign-tree",
            cmds: REQUIRED_GATE_COMMANDS,
          }),
        );
        assert.notEqual(
          auditCommit(second.dir, second.sha).precommit,
          "verified",
        );
      } finally {
        rmSync(second.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("persists the audit entry before consuming a pending marker", async function () {
    const { auditCommit } = await loadAuditModule();
    const { writeVerifiedMarker } = await import("../scripts/runPreCommit.mjs");
    const { dir, sha, tree } = makeRepo();
    try {
      writeVerifiedMarker({
        root: dir,
        tree,
        commands: REQUIRED_GATE_COMMANDS,
      });
      const marker = path.join(
        dir,
        ".git",
        "banyan",
        "markers",
        `${tree}.json`,
      );
      const auditFile = path.join(dir, ".git", "banyan", "audit.log");
      mkdirSync(auditFile, { recursive: true });
      assert.throws(() => auditCommit(dir, sha));
      assert.isTrue(existsSync(marker));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the five installed hooks by content and reports unknown chains", async function () {
    const { checkHooks } = await import("../scripts/checkHooks.mjs");
    const { installGitHook } = await import("../scripts/installGitHooks.mjs");
    const dir = mkdtempSync(path.join(tmpdir(), "banyan-hooks-"));
    try {
      git(dir, ["init"]);
      cpSync(path.join(ROOT, ".githooks"), path.join(dir, ".githooks"), {
        recursive: true,
      });
      for (const name of [
        "pre-commit",
        "commit-msg",
        "pre-push",
        "post-commit",
        "post-rewrite",
      ]) {
        await installGitHook(
          path.join(dir, ".git", "hooks", name),
          path.join(dir, ".githooks", name),
        );
      }
      assert.deepEqual(checkHooks(dir).errors, []);
      rmSync(path.join(dir, ".git", "hooks", "post-commit"));
      assert.match(
        checkHooks(dir).errors.join("\n"),
        /post-commit is not installed/,
      );
      git(dir, ["config", "core.hooksPath", path.join(dir, "custom-hooks")]);
      const custom = checkHooks(dir);
      assert.deepEqual(custom.errors, []);
      assert.match(
        custom.statuses
          .map((entry: { status: string }) => entry.status)
          .join("\n"),
        /chain unknown/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
