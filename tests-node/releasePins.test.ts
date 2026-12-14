import { assert } from "chai";

const pin = "a".repeat(40);
const other = "b".repeat(40);
type FakeResult = { status: number; stdout: string; stderr: string };
const ok: FakeResult = {
  status: 0,
  stdout: "[verify:integrations] OK (14 checks).\n",
  stderr: "",
};

async function check(
  overrides: Record<string, string>,
  result: FakeResult = ok,
) {
  const { checkSubmodules } =
    await import("../scripts/checkReleaseMaterials.mjs");
  const replies: Record<string, string> = {
    "ls-tree": `160000 commit ${pin}\tfrontend\0`,
    "rev-parse": pin,
    "--show-prefix": "",
    status: "",
    config: "https://example.invalid/frontend.git",
    "ls-remote": `${pin}\trefs/heads/main\n`,
    ...overrides,
  };
  function query(_cwd: string, args: string[]) {
    const key =
      args.find((arg) => arg === "--show-prefix") ??
      args.find((arg) => arg in replies);
    if (!key) throw new Error("unexpected git command");
    return replies[key];
  }
  return checkSubmodules(
    ".",
    "release",
    { submodules: ["frontend"] },
    query,
    () => result,
  );
}

describe("RLS-5 release pins", function () {
  it("accepts a clean advertised pin and verified artifacts", async function () {
    assert.deepEqual(await check({}), []);
  });

  for (const [key, value, reason] of [
    ["ls-tree", "100644 blob " + pin + "\tfrontend\0", /gitlink/],
    ["ls-tree", "", /gitlink/],
    ["rev-parse", other, /HEAD/],
    ["status", "?? new", /dirty/],
    ["status", "M  tracked", /dirty/],
  ] as const) {
    it(
      "rejects " + key + " " + (key === "ls-tree" && value ? "blob" : value),
      async function () {
        const [error] = await check({ [key]: value });
        assert.match(error, /^RLS-5:/);
        assert.match(error, reason);
      },
    );
  }

  const missingEvidence: Array<[number, Record<string, string>]> = [
    [0, { "--show-prefix": "frontend/" }],
    [1, { "ls-remote": "" }],
    [2, { "ls-remote": other + "\trefs/heads/main\n" }],
    [3, { "ls-remote": pin + "\tinvalid\n" }],
  ];
  for (const [index, overrides] of missingEvidence) {
    it("requires evidence from " + index, async function () {
      assert.match((await check(overrides))[0], /^RLS-5-INCONCLUSIVE:/);
    });
  }

  it("accepts an ancestor of an advertised branch", async function () {
    assert.deepEqual(
      await check({
        "ls-remote": other + "\trefs/heads/main\n",
        "merge-base": "",
      }),
      [],
    );
  });

  it("fails closed without a submodule policy", async function () {
    const { checkSubmodules } =
      await import("../scripts/checkReleaseMaterials.mjs");
    const errors = checkSubmodules(
      ".",
      "release",
      { submodules: [] },
      () => {
        throw new Error("git must not run");
      },
      () => ok,
    );
    assert.match(errors[0], /^RLS-5-INCONCLUSIVE: missing submodule policy/);
  });

  it("rejects proven digest mismatches and requires verifier evidence", async function () {
    const mismatch = {
      status: 1,
      stdout: "",
      stderr:
        "  FAIL  WPS file digest mismatch: index.html\n[verify:integrations] 1 failure(s); 10 check(s) passed.\n",
    };
    assert.match((await check({}, mismatch))[0], /^RLS-5:/);

    for (const stderr of [
      "",
      "tool crashed",
      "  FAIL  integration-manifest.json is missing",
    ]) {
      const result = { status: stderr ? 1 : 0, stdout: "", stderr };
      assert.match((await check({}, result))[0], /^RLS-5-INCONCLUSIVE:/);
    }
  });
});
