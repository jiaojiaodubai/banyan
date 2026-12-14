import { assert } from "chai";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanGitEnv } from "../scripts/lib/hookPaths.mjs";

async function loadAuthorizeModule() {
  return import("../scripts/authorize.mjs");
}

function makeRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "banyan-authorize-"));
  return root;
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: cleanGitEnv(),
  }).trim();
}

function makeLinkedRepo() {
  const base = mkdtempSync(path.join(tmpdir(), "banyan-authorize-linked-"));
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
  return { base, main, linked };
}

describe("local authorization friction (F3)", function () {
  this.timeout(10000);

  it("writes an audit record and matches actions/refs until expiry", async function () {
    const { createAuthorization, findAuthorization } =
      await loadAuthorizeModule();
    const root = makeRoot();
    try {
      const { file, record } = createAuthorization({
        root,
        action: "tag-move",
        refs: ["refs/tags/v1.0.0"],
        reason: "re-issue the beta tag",
        userQuote: "go ahead",
        expires: "10m",
      });
      assert.isTrue(file.endsWith(`${record.id}.json`));
      assert.equal(record.action, "tag-move");
      assert.equal(record.userQuote, "go ahead");
      assert.isOk(
        findAuthorization({
          root,
          action: "tag-move",
          ref: "refs/tags/v1.0.0",
        }),
      );
      assert.isNull(
        findAuthorization({
          root,
          action: "force-push",
          ref: "refs/tags/v1.0.0",
        }),
      );
      assert.isNull(
        findAuthorization({
          root,
          action: "tag-move",
          ref: "refs/tags/v2.0.0",
        }),
      );
      assert.isNull(
        findAuthorization({
          root,
          action: "tag-move",
          ref: "refs/tags/v1.0.0",
          now: Date.parse(record.expiresAt) + 1,
        }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("supports wildcard refs and rejects incomplete CLI records", async function () {
    const { createAuthorization, main } = await loadAuthorizeModule();
    const root = makeRoot();
    try {
      createAuthorization({
        root,
        action: "delete-refs",
        refs: ["refs/heads/*"],
        reason: "cleanup",
        userQuote: "yes",
      });
      const { findAuthorization } = await loadAuthorizeModule();
      assert.isOk(
        findAuthorization({
          root,
          action: "delete-refs",
          ref: "refs/heads/old",
        }),
      );
      assert.equal(main(["--root", root, "--action", "delete-refs"]), 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stores authorizations in the shared Git dir for linked worktrees", async function () {
    const { authorizationDir, createAuthorization, findAuthorization } =
      await loadAuthorizeModule();
    const { base, main, linked } = makeLinkedRepo();
    try {
      assert.equal(authorizationDir(linked), authorizationDir(main));
      const { file } = createAuthorization({
        root: linked,
        action: "tag-move",
        refs: ["refs/tags/v1.0.0"],
        reason: "linked worktree push",
        userQuote: "yes",
      });
      assert.isTrue(existsSync(file));
      assert.isOk(
        findAuthorization({
          root: main,
          action: "tag-move",
          ref: "refs/tags/v1.0.0",
        }),
      );
      assert.isOk(
        findAuthorization({
          root: linked,
          action: "tag-move",
          ref: "refs/tags/v1.0.0",
        }),
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("ignores records with an invalid expiry", async function () {
    const { authorizationDir, findAuthorization } = await loadAuthorizeModule();
    const root = makeRoot();
    try {
      const dir = authorizationDir(root);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, "invalid.json"),
        JSON.stringify({
          action: "tag-move",
          refs: ["refs/tags/v1.0.0"],
          expiresAt: "not-a-date",
        }),
      );
      assert.isNull(
        findAuthorization({
          root,
          action: "tag-move",
          ref: "refs/tags/v1.0.0",
        }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
