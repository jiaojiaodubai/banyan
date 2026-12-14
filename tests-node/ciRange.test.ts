import { assert } from "chai";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadRangeModule() {
  return import("../scripts/ciCommitRange.mjs");
}

describe("CI commit range (E1)", function () {
  this.timeout(20000);

  it("resolves a normal push and a pull request", async function () {
    const { resolveCommitRange } = await loadRangeModule();
    const push = resolveCommitRange({
      eventName: "push",
      payload: { before: "a".repeat(40), after: "b".repeat(40) },
    });
    assert.equal(push.ok, true);
    assert.equal(push.range, `${"a".repeat(40)}..${"b".repeat(40)}`);

    const pr = resolveCommitRange({
      eventName: "pull_request",
      payload: {
        pull_request: {
          base: { sha: "c".repeat(40) },
          head: { sha: "d".repeat(40) },
        },
      },
    });
    assert.equal(pr.ok, true);
    assert.equal(pr.range, `${"c".repeat(40)}..${"d".repeat(40)}`);
  });

  it("fails closed on a zero-before push instead of falling back to HEAD~1", async function () {
    const { resolveCommitRange } = await loadRangeModule();
    const result = resolveCommitRange({
      eventName: "push",
      payload: { before: "0".repeat(40), after: "b".repeat(40) },
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /CI-RANGE-ZERO-BEFORE/);
    assert.notInclude(result.reason, "HEAD~1");
  });

  it("routes a forced push to explicit rewrite verification", async function () {
    const { resolveCommitRange, main } = await loadRangeModule();
    const before = "a".repeat(40);
    const after = "b".repeat(40);
    const resolved = resolveCommitRange({
      eventName: "push",
      payload: { before, after, forced: true },
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.mode, "rewrite");
    assert.equal(resolved.base, before);
    assert.equal(resolved.head, after);
    assert.equal(resolved.range, "");

    const dir = mkdtempSync(path.join(tmpdir(), "banyan-ci-range-"));
    try {
      const output = path.join(dir, "github-output");
      const event = path.join(dir, "event.json");
      writeFileSync(event, JSON.stringify({ before, after, forced: true }));
      const status = main(["--github-output", "--root", dir], {
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
      });
      assert.equal(status, 0);
      assert.equal(
        readFileSync(output, "utf8"),
        `mode=rewrite\nbase=${before}\nhead=${after}\nrange=\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the CI workflow on full history and range checks", function () {
    const ci = readFileSync(
      path.join(ROOT, ".github/workflows/ci.yml"),
      "utf8",
    );
    assert.include(ci, "0.6.0-beta");
    assert.include(ci, "fetch-depth: 0");
    assert.include(ci, "scripts/ciCommitRange.mjs");
    assert.include(ci, "check:commits --range");
    assert.include(ci, "check:history --mode release-line");
    assert.include(ci, "steps.range.outputs.mode");
    assert.include(ci, "merge-base --is-ancestor");
    assert.match(ci, /workflow_dispatch:/);
    assert.include(ci, "steps.range.outputs.mode == 'rewrite'");
    assert.include(ci, "steps.range.outputs.mode != 'rewrite'");
    assert.include(ci, "Rewrite verification required");
    assert.include(ci, "explicit verification required");
    assert.include(ci, "Optional head sha for one exact historical range");
    assert.include(ci, "defaults to the dispatched ref");
  });

  it("requires an explicit dispatch base SHA", async function () {
    const { resolveCommitRange } = await loadRangeModule();
    assert.equal(
      resolveCommitRange({ eventName: "workflow_dispatch", dispatchBase: "" })
        .ok,
      false,
    );
    const dispatch = resolveCommitRange({
      eventName: "workflow_dispatch",
      dispatchBase: "a".repeat(40),
      payload: { inputs: { head: "b".repeat(40) } },
    });
    assert.equal(dispatch.ok, true);
    assert.equal(dispatch.mode, "dispatch");
    assert.equal(dispatch.base, "a".repeat(40));
    assert.equal(dispatch.head, "b".repeat(40));
    assert.equal(dispatch.range, `${"a".repeat(40)}..${"b".repeat(40)}`);
    assert.equal(
      resolveCommitRange({
        eventName: "workflow_dispatch",
        dispatchBase: "abc1234",
      }).ok,
      true,
    );
    for (const base of [
      "HEAD",
      "--all",
      "a..b",
      "a b",
      `${"a".repeat(20)}..${"b".repeat(20)}`,
    ]) {
      const invalid = resolveCommitRange({
        eventName: "workflow_dispatch",
        dispatchBase: base,
      });
      assert.isFalse(invalid.ok, base);
      assert.match(invalid.reason, /CI-RANGE-DISPATCH/);
    }
    assert.isFalse(
      resolveCommitRange({
        eventName: "workflow_dispatch",
        payload: { inputs: { base: "HEAD" } },
      }).ok,
    );
  });

  it("rejects unknown or noop events", async function () {
    const { resolveCommitRange } = await loadRangeModule();
    assert.equal(
      resolveCommitRange({
        eventName: "push",
        payload: { before: "a".repeat(40), after: "a".repeat(40) },
      }).ok,
      false,
    );
    assert.equal(resolveCommitRange({ eventName: "schedule" }).ok, false);
  });

  it("writes mode, base, head and range to GITHUB_OUTPUT", async function () {
    const { main } = await loadRangeModule();
    const dir = mkdtempSync(path.join(tmpdir(), "banyan-ci-range-"));
    try {
      const output = path.join(dir, "github-output");
      const event = path.join(dir, "event.json");
      writeFileSync(
        event,
        JSON.stringify({
          pull_request: {
            base: { sha: "c".repeat(40) },
            head: { sha: "d".repeat(40) },
          },
        }),
      );
      const status = main(["--github-output", "--root", dir], {
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
      });
      assert.equal(status, 0);
      assert.equal(
        readFileSync(output, "utf8"),
        `mode=pr\nbase=${"c".repeat(40)}\nhead=${"d".repeat(40)}\nrange=${"c".repeat(40)}..${"d".repeat(40)}\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits mode=push for a verified push ancestry", async function () {
    const { main } = await loadRangeModule();
    const dir = mkdtempSync(path.join(tmpdir(), "banyan-ci-range-"));
    try {
      const git = (args: string[]) =>
        execFileSync("git", args, {
          cwd: dir,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
      git(["init", "-q"]);
      git(["config", "user.name", "Banyan Test"]);
      git(["config", "user.email", "banyan@example.invalid"]);
      writeFileSync(path.join(dir, "a.txt"), "one\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "chore: init"]);
      const base = git(["rev-parse", "HEAD"]).trim();
      writeFileSync(path.join(dir, "a.txt"), "two\n");
      git(["commit", "-q", "-am", "feat: second"]);
      const head = git(["rev-parse", "HEAD"]).trim();
      const event = path.join(dir, "event.json");
      const output = path.join(dir, "github-output");
      writeFileSync(event, JSON.stringify({ before: base, after: head }));
      const status = main(["--github-output", "--root", dir], {
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
      });
      assert.equal(status, 0);
      assert.equal(
        readFileSync(output, "utf8"),
        `mode=push\nbase=${base}\nhead=${head}\nrange=${base}..${head}\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an unverifiable push instead of emitting a range", async function () {
    const { main } = await loadRangeModule();
    const dir = mkdtempSync(path.join(tmpdir(), "banyan-ci-range-"));
    try {
      const output = path.join(dir, "github-output");
      const event = path.join(dir, "event.json");
      writeFileSync(
        event,
        JSON.stringify({ before: "a".repeat(40), after: "b".repeat(40) }),
      );
      const status = main(["--github-output", "--root", dir], {
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
      });
      assert.equal(status, 1);
      assert.isFalse(existsSync(output));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a push whose base is not an ancestor of head", async function () {
    const { main } = await loadRangeModule();
    const dir = mkdtempSync(path.join(tmpdir(), "banyan-ci-range-"));
    try {
      const git = (args: string[]) =>
        execFileSync("git", args, {
          cwd: dir,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
      git(["init", "-q"]);
      git(["config", "user.name", "Banyan Test"]);
      git(["config", "user.email", "banyan@example.invalid"]);
      writeFileSync(path.join(dir, "a.txt"), "one\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "chore: init"]);
      git(["checkout", "-q", "-b", "side"]);
      writeFileSync(path.join(dir, "b.txt"), "two\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "feat: side"]);
      const head = git(["rev-parse", "HEAD"]).trim();
      git(["checkout", "-q", "-"]);
      writeFileSync(path.join(dir, "a.txt"), "three\n");
      git(["commit", "-q", "-am", "feat: main moved"]);
      const before = git(["rev-parse", "HEAD"]).trim();
      const event = path.join(dir, "event.json");
      writeFileSync(
        event,
        JSON.stringify({ before, after: head, forced: false }),
      );
      assert.equal(
        main(["--root", dir], {
          GITHUB_EVENT_NAME: "push",
          GITHUB_EVENT_PATH: event,
        }),
        1,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
