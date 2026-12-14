import { assert } from "chai";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

async function loadHistoryModule() {
  return import("../scripts/checkHistory.mjs");
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-history-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "Banyan Test"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, ["add", "a.txt"]);
  git(dir, ["commit", "-m", "chore: init"]);
  const base = git(dir, ["rev-parse", "HEAD"]).trim();
  return { dir, base };
}

function commitFile(
  dir: string,
  file: string,
  content: string,
  message: string,
) {
  writeFileSync(path.join(dir, file), content);
  git(dir, ["add", file]);
  git(dir, ["commit", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

describe("history linter (C5)", function () {
  this.timeout(20000);

  it("rejects a fixup! commit on the release line", async function () {
    const { dir, base } = makeRepo();
    try {
      commitFile(dir, "a.txt", "two\n", "feat: add a feature");
      commitFile(dir, "a.txt", "three\n", "fixup! feat: add a feature");
      const { releaseLineRevs, inspect } = await loadHistoryModule();
      const result = inspect(releaseLineRevs(`${base}..HEAD`, dir), dir);
      assert.isTrue(
        result.violations.some((violation: string) =>
          violation.startsWith("HI-1:"),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts a clean release line", async function () {
    const { dir, base } = makeRepo();
    try {
      commitFile(dir, "a.txt", "two\n", "feat: add a feature");
      const { releaseLineRevs, inspect } = await loadHistoryModule();
      const result = inspect(releaseLineRevs(`${base}..HEAD`, dir), dir);
      assert.deepEqual(result.violations, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a non-release commit touching CHANGELOG.md", async function () {
    const { dir, base } = makeRepo();
    try {
      commitFile(dir, "CHANGELOG.md", "# changes\n", "docs: update changelog");
      const { releaseLineRevs, inspect } = await loadHistoryModule();
      const result = inspect(releaseLineRevs(`${base}..HEAD`, dir), dir);
      assert.isTrue(
        result.violations.some((violation: string) =>
          violation.startsWith("HI-2:"),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects two release commits in one range", async function () {
    const { dir, base } = makeRepo();
    try {
      commitFile(
        dir,
        "a.txt",
        "two\n",
        "chore(publish): release v0.6.0-beta.4",
      );
      commitFile(
        dir,
        "a.txt",
        "three\n",
        "chore(publish): release v0.6.0-beta.4",
      );
      const { releaseLineRevs, inspect } = await loadHistoryModule();
      const result = inspect(releaseLineRevs(`${base}..HEAD`, dir), dir);
      assert.isTrue(
        result.violations.some((violation: string) =>
          violation.startsWith("HI-3:"),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports fixups from all refs without treating them as release-line facts", async function () {
    const { dir, base } = makeRepo();
    try {
      commitFile(dir, "a.txt", "two\n", "feat: add a feature");
      commitFile(dir, "a.txt", "three\n", "fixup! feat: add a feature");
      const { allRefsRevs, inspectAllRefs, releaseLineRevs, inspect } =
        await loadHistoryModule();
      const allRefs = inspectAllRefs(allRefsRevs(dir), dir);
      assert.isTrue(
        allRefs.fixups.some((finding: string) => finding.startsWith("HI-1:")),
      );
      const releaseLine = inspect(releaseLineRevs(`${base}..HEAD`, dir), dir);
      assert.isTrue(
        releaseLine.violations.some((violation: string) =>
          violation.startsWith("HI-1:"),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an empty range instead of reporting a clean release line", async function () {
    const { dir, base } = makeRepo();
    try {
      const { releaseLineRevs } = await loadHistoryModule();
      assert.throws(
        () => releaseLineRevs(`${base}..${base}`, dir),
        /RANGE-EMPTY/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("includes every commit added by a forked pull request", async function () {
    const { dir, base } = makeRepo();
    try {
      git(dir, ["checkout", "-q", "-b", "feature"]);
      const first = commitFile(dir, "a.txt", "two\n", "feat: fork commit");
      const second = commitFile(
        dir,
        "CHANGELOG.md",
        "# changes\n",
        "docs: fork changelog",
      );
      git(dir, ["checkout", "-q", "-B", "main", base]);
      commitFile(dir, "a.txt", "main\n", "feat: main moved on");
      const baseTip = git(dir, ["rev-parse", "HEAD"]).trim();
      const { releaseLineRevs, inspect } = await loadHistoryModule();
      const revs = releaseLineRevs(`${baseTip}..${second}`, dir);
      assert.deepEqual(revs, [first, second]);
      const result = inspect(revs, dir);
      assert.isTrue(
        result.violations.some((violation: string) =>
          violation.startsWith("HI-2:"),
        ),
      );
      assert.equal(result.checked, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still flags CHANGELOG.md when it is renamed away", async function () {
    const { dir } = makeRepo();
    try {
      commitFile(dir, "CHANGELOG.md", "# changes\n", "chore: seed");
      const seeded = git(dir, ["rev-parse", "HEAD"]).trim();
      git(dir, ["mv", "CHANGELOG.md", "CHANGELOG.old.md"]);
      git(dir, ["commit", "-q", "-m", "docs: rename changelog"]);
      const renamed = git(dir, ["rev-parse", "HEAD"]).trim();
      const { releaseLineRevs, inspect } = await loadHistoryModule();
      const result = inspect(
        releaseLineRevs(`${seeded}..${renamed}`, dir),
        dir,
      );
      assert.isTrue(
        result.violations.some((violation: string) =>
          violation.startsWith("HI-2:"),
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
