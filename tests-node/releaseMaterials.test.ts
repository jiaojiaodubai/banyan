import { assert } from "chai";
import { execFileSync, spawnSync } from "node:child_process";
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
const FIXTURES = path.join(ROOT, "tests-node/fixtures/release");

const DEFAULT_FEATURE_CHANGELOG = `# Changelog

## v0.0.2

### 🚀 Features

- **core:** add feature

## v0.0.1

### 🚀 Enhancements

- **core:** initial
`;

type FakeSpawnResult = {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
  signal?: string | null;
};

type SpawnMock = (
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv },
) => FakeSpawnResult;

async function loadReleaseModule() {
  return import("../scripts/checkReleaseMaterials.mjs");
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function writeJson(file: string, value: unknown) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function sample(name: string): unknown {
  return JSON.parse(
    readFileSync(path.join(FIXTURES, `outdated-${name}.json`), "utf8"),
  ) as unknown;
}

const tempDirs: string[] = [];

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "banyan-release-"));
  tempDirs.push(dir);
  return dir;
}

type RepoOptions = {
  subjects?: string[];
  initialTag?: boolean;
  lightweightTag?: boolean;
  moveHeadAfterTag?: boolean;
  extraFile?: boolean;
  packageManager?: string;
  releaseChangelog?: string;
};

function makeRepo(options: RepoOptions = {}) {
  const dir = tempDir();
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Banyan Test[bot]"]);
  git(dir, ["config", "user.email", "banyan@example.invalid"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  for (const entry of [
    "agent/release-whitelist.json",
    "agent/changelog-types.json",
    "agent/release-config.json",
  ]) {
    mkdirSync(path.dirname(path.join(dir, entry)), { recursive: true });
    copyFileSync(path.join(ROOT, entry), path.join(dir, entry));
  }
  copyFileSync(
    path.join(ROOT, "changelog.config.mjs"),
    path.join(dir, "changelog.config.mjs"),
  );
  writeJson(path.join(dir, "package.json"), {
    name: "fixture",
    version: "0.0.1",
  });
  writeFileSync(
    path.join(dir, "CHANGELOG.md"),
    "# Changelog\n\n## v0.0.1\n\n### 🚀 Enhancements\n\n- **core:** initial\n",
  );
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "chore: init"]);
  const initial = git(dir, ["rev-parse", "HEAD"]).trim();
  if (options.initialTag !== false) {
    git(dir, ["tag", "-a", "v0.0.1", "-m", "v0.0.1"]);
  }

  const subjects = options.subjects ?? ["feat(core): add feature"];
  const featureCommits: string[] = [];
  if (subjects.length) {
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(path.join(dir, "src/core.ts"), "export const value = 1;\n");
    git(dir, ["add", "-A"]);
    for (const subject of subjects) {
      git(dir, ["commit", "--allow-empty", "-m", subject]);
      featureCommits.push(git(dir, ["rev-parse", "HEAD"]).trim());
    }
  }
  const featureTip = git(dir, ["rev-parse", "HEAD"]).trim();
  writeJson(path.join(dir, "package.json"), {
    name: "fixture",
    version: "0.0.2",
    packageManager: options.packageManager ?? "pnpm@10.24.0",
  });
  writeFileSync(
    path.join(dir, "CHANGELOG.md"),
    options.releaseChangelog ?? DEFAULT_FEATURE_CHANGELOG,
  );
  if (options.extraFile) {
    mkdirSync(path.join(dir, "typings"), { recursive: true });
    writeFileSync(path.join(dir, "typings/i10n.d.ts"), "export {};\n");
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "chore(publish): release v0.0.2"]);
  const release = git(dir, ["rev-parse", "HEAD"]).trim();
  if (options.lightweightTag) git(dir, ["tag", "v0.0.2"]);
  else git(dir, ["tag", "-a", "v0.0.2", "-m", "v0.0.2"]);
  if (options.moveHeadAfterTag) {
    writeFileSync(path.join(dir, "after.txt"), "after\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-m", "docs: after the release"]);
  }
  return { dir, release, initial, featureCommits, featureTip };
}

function siblingRelease(dir: string, parent: string, changelog: string) {
  writeFileSync(path.join(dir, "CHANGELOG.md"), changelog);
  git(dir, ["add", "CHANGELOG.md"]);
  const tree = git(dir, ["write-tree"]).trim();
  return git(dir, [
    "commit-tree",
    tree,
    "-p",
    parent,
    "-m",
    "chore(publish): release v0.0.2",
  ]).trim();
}

async function run(
  dir: string,
  options: Record<string, unknown>,
  spawn?: SpawnMock,
) {
  const { checkReleaseMaterials } = await loadReleaseModule();
  return checkReleaseMaterials({ root: dir, ...options }, spawn);
}

describe("release materials gate (C2)", function () {
  this.timeout(30000);

  after(function () {
    for (const dir of tempDirs) {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it("rejects conflicting, repeated and malformed CLI modes", function () {
    const script = path.join(ROOT, "scripts/checkReleaseMaterials.mjs");
    const help = spawnSync(process.execPath, [script, "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Usage:/);
    for (const args of [
      ["--commit", "dec0e1b", "--deps", "--json"],
      ["--preflight", "--commit", "dec0e1b", "--deps"],
      ["--preflight", "--tag", "v1"],
      ["--preflight", "--allow", "x"],
      ["--preflight", "--commit"],
      ["--commit", "HEAD", "--submodules"],
      ["--tag", "v1", "--tag", "v2"],
      ["--strict"],
      ["--strict", "--tag", "v1"],
    ]) {
      const result = spawnSync(process.execPath, [script, ...args], {
        cwd: ROOT,
        encoding: "utf8",
      });
      assert.equal(result.status, 2, args.join(" "));
      if (args.includes("--deps")) {
        assert.equal(
          result.stderr.trim(),
          "RLS-ARGS: --deps requires --tag; --commit is object-only",
        );
      }
      if (args.includes("--strict") && !args.includes("--preflight")) {
        assert.equal(
          result.stderr.trim(),
          "RLS-ARGS: --strict requires --preflight",
        );
      }
    }
  });

  it("accepts an annotated release and rejects lightweight or moved tags", async function () {
    const annotated = makeRepo();
    const accepted = await run(annotated.dir, { tag: "v0.0.2" });
    assert.equal(accepted.code, 0, JSON.stringify(accepted));

    const lightweight = makeRepo({ lightweightTag: true });
    const lightweightResult = await run(lightweight.dir, { tag: "v0.0.2" });
    assert.equal(lightweightResult.code, 1);
    assert.match(
      lightweightResult.errors.join("\n"),
      /RLS-1: release tag must be annotated/,
    );

    const moved = makeRepo({ moveHeadAfterTag: true });
    const movedResult = await run(moved.dir, { tag: "v0.0.2" });
    assert.equal(movedResult.code, 1);
    assert.match(
      movedResult.errors.join("\n"),
      /RLS-1: release tag does not point/,
    );
    const pinned = await run(moved.dir, { commit: moved.release });
    assert.equal(pinned.code, 0, JSON.stringify(pinned));
  });

  it("rejects release commits with non-release paths", async function () {
    const { dir, release } = makeRepo({ extraFile: true });
    const result = await run(dir, { commit: release });
    assert.equal(result.code, 1);
    assert.match(
      result.errors.join("\n"),
      /RLS-2: release commit touches non-release path: typings\/i10n\.d\.ts/,
    );
  });

  it("preflights the worktree against the release candidate set", async function () {
    const { dir } = makeRepo();
    mkdirSync(path.join(dir, "typings"), { recursive: true });
    writeFileSync(path.join(dir, "typings/i10n.d.ts"), "export {};\n");
    git(dir, ["add", "typings/i10n.d.ts"]);
    git(dir, ["commit", "-m", "chore: track generated typings"]);
    assert.equal((await run(dir, { preflight: true })).code, 0);
    writeFileSync(
      path.join(dir, "package.json"),
      '{"name":"fixture","version":"0.0.3"}\n',
    );
    assert.equal((await run(dir, { preflight: true })).code, 0);
    const strictPackage = await run(dir, { preflight: true, strict: true });
    assert.equal(strictPackage.code, 0);
    writeFileSync(
      path.join(dir, "typings/i10n.d.ts"),
      "export const generated = 2;\n",
    );
    assert.equal((await run(dir, { preflight: true })).code, 0);
    const strictGenerated = await run(dir, { preflight: true, strict: true });
    assert.equal(strictGenerated.code, 1);
    assert.match(
      strictGenerated.errors.join("\n"),
      /RLS-0: change outside the release candidate set: typings\/i10n\.d\.ts/,
    );
    writeFileSync(path.join(dir, "src/core.ts"), "export const value = 2;\n");
    const outside = await run(dir, { preflight: true });
    assert.equal(outside.code, 1);
    assert.match(
      outside.errors.join("\n"),
      /RLS-0: change outside the release candidate set: src\/core\.ts/,
    );
    writeFileSync(path.join(dir, "untracked.txt"), "x\n");
    const untracked = await run(dir, { preflight: true });
    assert.equal(untracked.code, 1);
    assert.match(
      untracked.errors.join("\n"),
      /RLS-0: untracked file must be committed or removed before release: untracked\.txt/,
    );
    const strictUntracked = await run(dir, { preflight: true, strict: true });
    assert.equal(strictUntracked.code, 1);
    assert.match(
      strictUntracked.errors.join("\n"),
      /RLS-0: untracked file must be committed or removed before release: untracked\.txt/,
    );
  });

  describe("RLS-3 changelog coverage", function () {
    const baseSubjects = [
      "feat(core): add feature",
      "fix(core): update Zotero (#42)",
      "ci: tweak pipeline",
      "feat(ui): add widget",
      "🚀 feat(core): add endpoint",
    ];
    const baseChangelog = `# Changelog

## v0.0.2

### 🚀 Features

- **core:** Add feature ([1111111](https://example.invalid/commit/1111111))
- **core:** Add endpoint

### 🩹 Fixes

- **core:** Update Zotero ([#42](https://example.invalid/pull/42))

### 🚀 Enhancements

- **ui:** Add widget

## v0.0.1

### 🚀 Enhancements

- **core:** initial
`;
    let repo: ReturnType<typeof makeRepo> | undefined;

    function shared() {
      if (!repo)
        throw new Error("shared fixture repository is not initialized");
      return repo;
    }

    before(function () {
      repo = makeRepo({
        subjects: baseSubjects,
        releaseChangelog: baseChangelog,
      });
      git(repo.dir, ["tag", "snapshot", repo.featureTip]);
      git(repo.dir, ["tag", "vnot-a-version", repo.featureTip]);
    });

    it("accepts generated entries with feat in Features and Enhancements and an auto v* tag", async function () {
      const result = await run(shared().dir, { tag: "v0.0.2" });
      assert.equal(result.code, 0, JSON.stringify(result));
      assert.equal(result.policySha, shared().release);
    });

    it("accepts rewritten, cross-section, merged and continuation markers", async function () {
      const { dir, featureTip, featureCommits } = shared();
      const featCore = featureCommits[0]!;
      const fixCore = featureCommits[1]!;
      const featUi = featureCommits[3]!;
      const featEmoji = featureCommits[4]!;
      const release = siblingRelease(
        dir,
        featureTip,
        `# Changelog

## v0.0.2

### 🩹 Fixes

- **core:** manually rewritten merged entry
  <!-- commits: ${featCore} ${fixCore} -->
- something moved across sections <!-- commits: ${featUi} -->

### 📦 Build

- endpoint note <!-- commits: ${featEmoji} -->

## v0.0.1
`,
      );
      const result = await run(dir, { commit: release, prevTag: "v0.0.1" });
      assert.equal(result.code, 0, JSON.stringify(result));
    });

    it("rejects missing generated entries and duplicate identical commits", async function () {
      const { dir, featureTip } = shared();
      const missing = siblingRelease(
        dir,
        featureTip,
        `# Changelog

## v0.0.2

### 🚀 Features

- **core:** Add feature
- **core:** Add endpoint

### 🩹 Fixes

- **core:** Update Zotero ([#42](https://example.invalid/pull/42))

## v0.0.1
`,
      );
      const result = await run(dir, { commit: missing, prevTag: "v0.0.1" });
      assert.equal(result.code, 1);
      assert.match(
        result.errors.join("\n"),
        /RLS-3: commit [a-f0-9]{40} has no matching changelog entry \(feat\(ui\): add widget\)/,
      );

      const repeats = makeRepo({
        subjects: ["feat(api): repeat entry", "feat(api): repeat entry"],
        releaseChangelog: `# Changelog

## v0.0.2

### 🚀 Features

- **api:** Repeat entry

## v0.0.1
`,
      });
      const duplicate = await run(repeats.dir, { commit: repeats.release });
      assert.equal(duplicate.code, 1);
      assert.match(
        duplicate.errors.join("\n"),
        /RLS-3: commit [a-f0-9]{40} has no matching changelog entry \(feat\(api\): repeat entry\)/,
      );
    });

    it("rejects invalid, out-of-range, invisible and duplicate commit markers", async function () {
      const { dir, featureTip, featureCommits, initial } = shared();
      const featCore = featureCommits[0]!;
      const fixCore = featureCommits[1]!;
      const ci = featureCommits[2]!;
      const featUi = featureCommits[3]!;
      const featEmoji = featureCommits[4]!;
      const release = siblingRelease(
        dir,
        featureTip,
        `# Changelog

## v0.0.2

### 🚀 Features

- short sha <!-- commits: ${featCore.slice(0, 12)} -->
- unknown <!-- commits: ${"0".repeat(40)} -->
- before range <!-- commits: ${initial} -->
- hidden <!-- commits: ${ci} -->
- duplicate <!-- commits: ${featUi} ${featUi} -->
- feature <!-- commits: ${featCore} -->
- endpoint <!-- commits: ${featEmoji} -->

## v0.0.1
`,
      );
      const result = await run(dir, { commit: release, prevTag: "v0.0.1" });
      assert.equal(result.code, 1);
      const errors = result.errors.join("\n");
      assert.match(errors, /RLS-3: invalid commits marker/);
      assert.match(errors, /not a visible commit in this release range/);
      assert.match(errors, /is referenced more than once/);
      assert.match(
        errors,
        new RegExp(`${fixCore} has no matching changelog entry`),
      );
    });

    it("rejects invalid previous tags and unknown ranges", async function () {
      const { dir, release } = shared();
      for (const prevTag of ["", "missing", "v0.0.2", "v0.0.2^"]) {
        const result = await run(dir, { commit: release, prevTag });
        assert.equal(result.code, 1, `${prevTag}: ${JSON.stringify(result)}`);
        assert.match(result.errors.join("\n"), /RLS-3: invalid/);
      }
      const untagged = makeRepo({ initialTag: false });
      const auto = await run(untagged.dir, { commit: untagged.release });
      assert.equal(auto.code, 1);
      assert.match(auto.errors.join("\n"), /RLS-3: invalid/);
    });
  });

  describe("RLS-4 dependency policy", function () {
    const versionResponse: FakeSpawnResult = {
      status: 0,
      stdout: "10.24.0\n",
      stderr: "",
    };
    function outdatedResponse(): FakeSpawnResult {
      return {
        status: 1,
        stdout: JSON.stringify(sample("current-ne-wanted")),
        stderr: "",
      };
    }

    it("validates accurate pnpm outdated JSON objects and fails closed", async function () {
      const { validateOutdatedJson } = await loadReleaseModule();
      const wanted = sample("current-ne-wanted");
      assert.deepEqual(validateOutdatedJson(wanted, 1), {
        code: 1,
        message: "RLS-4: current!=wanted: example-dependency 1.0.0 -> 1.1.0",
      });
      const mismatch = validateOutdatedJson(sample("schema-mismatch"), 1);
      assert.equal(mismatch.code, 3);
      assert.match(mismatch.message, /^RLS-4-INCONCLUSIVE:/);
      const latestOnly = validateOutdatedJson(
        {
          "@scope/x": {
            current: "1.0.0",
            wanted: "1.0.0",
            latest: "2.0.0",
          },
        },
        1,
      );
      assert.equal(latestOnly.code, 0);
      assert.match(
        latestOnly.message,
        /RLS-4: latest outside range: @scope\/x 1\.0\.0 -> 2\.0\.0/,
      );
      assert.deepEqual(validateOutdatedJson({}, 0), { code: 0, message: "" });

      const cases: Array<[unknown, number]> = [
        [[], 0],
        [wanted, 0],
        [wanted, 2],
        [{}, 1],
        [null, 0],
        [{ x: { current: "1.0.0", wanted: "1.0.0", latest: "unknown" } }, 1],
        [{ x: { current: "1.0.0", wanted: "1.2", latest: "2.0.0" } }, 1],
        [{ x: { current: "1.0.0", wanted: "1.0.0", latest: "1.2.3-01" } }, 1],
      ];
      for (const [value, status] of cases) {
        const result = validateOutdatedJson(value, status);
        assert.equal(result.code, 3, JSON.stringify(value));
        assert.match(result.message, /^RLS-4-INCONCLUSIVE:/);
      }
    });

    it("uses HEAD policy, sanitizes spawn env and rejects dependency drift before spawning", async function () {
      const { dir, release } = makeRepo();
      writeFileSync(path.join(dir, "agent/release-config.json"), "invalid");
      writeFileSync(path.join(dir, "agent/changelog-types.json"), "invalid");
      const calls: string[][] = [];
      const envs: NodeJS.ProcessEnv[] = [];
      const mock: SpawnMock = (_command, args, options) => {
        calls.push(args);
        envs.push(options.env);
        return {
          status: 0,
          stdout: args[0] === "--version" ? "10.24.0" : "{}",
          stderr: "",
        };
      };
      const result = await run(dir, { tag: "v0.0.2", deps: true }, mock);
      assert.equal(result.code, 0, JSON.stringify(result));
      assert.equal(result.policySha, release);
      assert.deepEqual(calls, [
        ["--version"],
        ["outdated", "--format", "json"],
      ]);
      assert.lengthOf(envs, 2);
      assert.equal(envs[0]?.npm_config_registry, "https://registry.npmjs.org");
      assert.equal(envs[0]?.npm_config_fetch_retries, "0");
      assert.equal(envs[0]?.npm_config_fetch_timeout, "120000");
      assert.lengthOf(
        Object.keys(envs[0] ?? {}).filter((key) =>
          /^npm_config_(registry|fetch_retries|fetch_timeout)$/i.test(key),
        ),
        3,
      );

      let driftCalls = 0;
      const driftMock: SpawnMock = () => {
        driftCalls += 1;
        return { status: 0, stdout: "{}", stderr: "" };
      };
      writeJson(path.join(dir, "package.json"), {
        name: "fixture",
        version: "0.0.2",
        packageManager: "pnpm@10.24.0",
        dependencies: { changed: "1.0.0" },
      });
      const drifted = await run(dir, { tag: "v0.0.2", deps: true }, driftMock);
      assert.equal(drifted.code, 3, JSON.stringify(drifted));
      assert.include(drifted.errors.join("\n"), "package.json");
      assert.equal(driftCalls, 0);
    });

    it("fails closed on pnpm version, network and output errors", async function () {
      const { runDeps } = await loadReleaseModule();
      const update = outdatedResponse();
      const cases: FakeSpawnResult[][] = [
        [{ ...versionResponse, stdout: "10.24.1\n" }],
        [{ ...versionResponse, status: 1 }],
        [{ ...versionResponse, stderr: "warning" }],
        [{ error: new Error("ENOENT") }],
        [versionResponse, { ...update, error: new Error("ETIMEDOUT") }],
        [versionResponse, { ...update, stderr: "network error" }],
        [versionResponse, { ...update, stdout: "invalid JSON" }],
        [versionResponse, { status: 1, stdout: "{}", stderr: "" }],
      ];
      for (const responses of cases) {
        let calls = 0;
        const mock: SpawnMock = () => {
          const response = responses[calls++];
          if (!response) throw new Error("unexpected spawn call");
          return response;
        };
        const result = runDeps(ROOT, mock);
        assert.equal(calls, responses.length);
        assert.equal(result.code, 3, JSON.stringify(responses));
        assert.match(result.message, /^RLS-4-INCONCLUSIVE:/);
      }
    });
  });

  it("rejects the historical dec0e1b release commit when the object is available", async function () {
    try {
      git(ROOT, ["cat-file", "-e", "dec0e1b"]);
    } catch {
      this.skip();
      return;
    }
    const result = await run(ROOT, { commit: "dec0e1b" });
    assert.equal(result.code, 1);
    assert.match(
      result.errors.join("\n"),
      /RLS-2: release commit touches non-release path: typings\/i10n\.d\.ts/,
    );
  });
});
