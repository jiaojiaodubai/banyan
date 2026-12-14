import { assert } from "chai";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanGitEnv } from "../scripts/lib/hookPaths.mjs";

const ZERO = "0000000000000000000000000000000000000000";

async function loadPrePushModule() {
  return import("../scripts/runPrePush.mjs");
}

async function loadAuthorizeModule() {
  return import("../scripts/authorize.mjs");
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
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-prepush-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "Banyan Test"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, ["add", "a.txt"]);
  git(dir, ["commit", "-m", "chore: init"]);
  const first = git(dir, ["rev-parse", "HEAD"]);
  writeFileSync(path.join(dir, "a.txt"), "b\n");
  git(dir, ["commit", "-am", "feat: second"]);
  const second = git(dir, ["rev-parse", "HEAD"]);
  return { dir, first, second };
}

function line(
  localRef: string,
  localSha: string,
  remoteRef: string,
  remoteSha: string,
) {
  return `${localRef} ${localSha} ${remoteRef} ${remoteSha}\n`;
}

async function markWip(dir: string, sha: string) {
  const { writeWipMarker } = await import("../scripts/runPreCommit.mjs");
  const { auditCommit } = await import("../scripts/auditHooks.mjs");
  const tree = git(dir, ["show", "-s", "--format=%T", sha]);
  writeWipMarker({ root: dir, tree, reason: "fixture WIP" });
  assert.equal(auditCommit(dir, sha).precommit, "wip");
}

describe("pre-push friction (D3)", function () {
  this.timeout(30000);

  it("allows fast-forward and create-only pushes without authorization", async function () {
    const { assessPush } = await loadPrePushModule();
    const { dir, first, second } = makeRepo();
    try {
      assert.deepEqual(
        assessPush({
          root: dir,
          input: line("refs/heads/main", first, "refs/heads/main", ZERO),
        }).errors,
        [],
      );
      assert.deepEqual(
        assessPush({
          root: dir,
          input: line("refs/heads/main", second, "refs/heads/main", first),
        }).errors,
        [],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires authorization for non-fast-forward, tag move and delete", async function () {
    const { assessPush } = await loadPrePushModule();
    const { createAuthorization } = await loadAuthorizeModule();
    const { dir, first, second } = makeRepo();
    try {
      const force = assessPush({
        root: dir,
        input: line("refs/heads/main", first, "refs/heads/main", second),
      });
      assert.match(
        force.errors.join("\n"),
        /PREPUSH-AUTHZ: force-push for refs\/heads\/main/,
      );
      const tag = assessPush({
        root: dir,
        input: line("refs/tags/v1.0.0", second, "refs/tags/v1.0.0", first),
      });
      assert.match(tag.errors.join("\n"), /PREPUSH-AUTHZ: tag-move/);
      const del = assessPush({
        root: dir,
        input: line("(delete)", ZERO, "refs/tags/v1.0.0", first),
      });
      assert.match(del.errors.join("\n"), /PREPUSH-AUTHZ: delete-refs/);

      createAuthorization({
        root: dir,
        action: "force-push",
        refs: ["refs/heads/main"],
        reason: "rebase",
        userQuote: "yes",
      });
      assert.deepEqual(
        assessPush({
          root: dir,
          input: line("refs/heads/main", first, "refs/heads/main", second),
        }).errors,
        [],
      );
      createAuthorization({
        root: dir,
        action: "tag-move",
        refs: ["refs/tags/v1.0.0"],
        reason: "reissue",
        userQuote: "yes",
      });
      assert.deepEqual(
        assessPush({
          root: dir,
          input: line("refs/tags/v1.0.0", second, "refs/tags/v1.0.0", first),
        }).errors,
        [],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses WIP commits before push", async function () {
    const { assessPush } = await loadPrePushModule();
    const { auditCommit } = await import("../scripts/auditHooks.mjs");
    const { writeWipMarker } = await import("../scripts/runPreCommit.mjs");
    const { dir, second } = makeRepo();
    try {
      const tree = git(dir, ["show", "-s", "--format=%T", second]);
      writeWipMarker({ root: dir, tree, reason: "spike" });
      auditCommit(dir, second);
      const result = assessPush({
        root: dir,
        input: line("refs/heads/main", second, "refs/heads/main", ZERO),
      });
      assert.match(result.errors.join("\n"), /WIP-UNVERIFIED/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an unresolvable local SHA even without WIP records", async function () {
    const { assessPush } = await loadPrePushModule();
    const { wipViolations } = await import("../scripts/runReleasePush.mjs");
    const { dir } = makeRepo();
    try {
      const missing = "f".repeat(40);
      const input = line("refs/heads/main", missing, "refs/heads/main", ZERO);
      assert.match(
        wipViolations(input, dir).join("\n"),
        /cannot resolve refs\/heads\/main/,
      );
      assert.match(
        assessPush({ root: dir, input }).errors.join("\n"),
        /cannot resolve refs\/heads\/main/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows a confirmed non-commit object when checking WIP history", async function () {
    const { assessPush } = await loadPrePushModule();
    const { dir } = makeRepo();
    try {
      const blob = git(dir, ["hash-object", "-w", "a.txt"]);
      const result = assessPush({
        root: dir,
        input: line("refs/tags/blob-only", blob, "refs/tags/blob-only", ZERO),
      });
      assert.deepEqual(result.errors, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds WIP commits anywhere in new-branch and annotated-tag history", async function () {
    const { assessPush } = await loadPrePushModule();
    const { dir, first, second } = makeRepo();
    try {
      await markWip(dir, first);
      const branch = assessPush({
        root: dir,
        input: line("refs/heads/feature", second, "refs/heads/feature", ZERO),
      });
      assert.match(branch.errors.join("\n"), /WIP-UNVERIFIED/);
      assert.include(branch.errors.join("\n"), first);

      git(dir, ["tag", "-a", "-m", "annotated tag", "v9.9.9", second]);
      const tagSha = git(dir, ["rev-parse", "refs/tags/v9.9.9"]);
      assert.notEqual(tagSha, second);
      const tag = assessPush({
        root: dir,
        input: line("refs/tags/v9.9.9", tagSha, "refs/tags/v9.9.9", ZERO),
      });
      assert.match(tag.errors.join("\n"), /WIP-UNVERIFIED/);
      assert.include(tag.errors.join("\n"), first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks only newly added history against the remote base", async function () {
    const { assessPush } = await loadPrePushModule();
    const { dir, first, second } = makeRepo();
    try {
      await markWip(dir, first);
      const fastForward = assessPush({
        root: dir,
        input: line("refs/heads/main", second, "refs/heads/main", first),
      });
      assert.deepEqual(fastForward.errors, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the remote cannot be read", async function () {
    const { main } = await loadPrePushModule();
    const { dir, first, second } = makeRepo();
    try {
      const code = await main([], {
        root: dir,
        remoteUrl: "file:///definitely/not/a/repo",
        input: line("refs/heads/main", first, "refs/heads/main", second),
      });
      assert.equal(code, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
