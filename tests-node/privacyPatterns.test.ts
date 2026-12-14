import { assert } from "chai";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadPrivacyModule() {
  return import("../scripts/checkPrivacyPatterns.mjs");
}

describe("privacy path scanner (C3)", function () {
  this.timeout(10000);

  it("detects escaped Windows paths in source text", async function () {
    const { scanFileContent } = await loadPrivacyModule();
    const paths = [
      ["C:", "Users", "alice", "Zotero", "banyan"],
      ["C:", "Users", "example", "Documents", "My Draft.docx"],
      ["C:", "VIP", "project"],
    ].map((parts) => parts.join("\\\\"));
    assert.deepEqual(
      paths.map((value) => scanFileContent("fixture.ts", value)[0]?.rule),
      ["PRIV-1", "PRIV-1", "PRIV-2"],
    );
  });

  it("flags quoted workspace roots without a trailing separator", async function () {
    const { scanFileContent } = await loadPrivacyModule();
    const roots = ["/", "\\\\"].map((separator) => '"C:' + separator + 'VIP"');
    assert.deepEqual(
      roots.map((root) => scanFileContent("fixture.ts", root)[0]?.rule),
      ["PRIV-2", "PRIV-2"],
    );
    const viper = ["C:", "VIPER", "project"].join("\\");
    assert.deepEqual(
      scanFileContent("fixture.ts", `const p = "${viper}";`),
      [],
    );
  });

  it("limits inline waivers to their own line even before wrapped assertions", async function () {
    const { scanFileContent } = await loadPrivacyModule();
    const comment =
      "// banyan:allow privacy -- synthetic path; expires 2030-01-01; approved-by maintainer";
    const profile = ["C:", "Users", "example"].join("/");
    const inline = `const p = "${profile}"; ${comment}`;
    const workspace = ["C:", "VIP"].join("/");
    for (const prefix of [
      [inline],
      [inline, "assert.equal("],
      [`  ${comment}`, profile],
    ]) {
      const content = [...prefix, workspace].join("\n");
      const violations = scanFileContent("fixture.test.ts", content);
      assert.lengthOf(violations, 1);
      assert.include(violations[0], {
        line: prefix.length + 1,
        rule: "PRIV-2",
      });
    }
  });

  it("passes on the current tracked tree", async function () {
    const { validatePrivacy } = await loadPrivacyModule();
    assert.deepEqual(validatePrivacy(ROOT), []);
  });

  it("flags Windows profiles, workspace roots, POSIX homes, DSH sessions and local logs", async function () {
    const { scanFileContent } = await loadPrivacyModule();
    const violations = scanFileContent(
      "fixture.ts",
      [
        'const a = "C:' + '\\Users\\alice\\Documents\\a.docx";',
        'const b = "C:' + '\\VIP\\project";',
        // banyan:allow privacy -- synthetic POSIX path sample; expires 2027-12-31; approved-by maintainer
        'const c = "/home/alice/work";',
        // banyan:allow privacy -- synthetic DSH session sample; expires 2027-12-31; approved-by maintainer
        'const d = ".dsh/sessions";',
        // banyan:allow privacy -- synthetic local log sample; expires 2027-12-31; approved-by maintainer
        'const e = "dev/test-results.log";',
      ].join("\n"),
    );
    assert.deepEqual(
      violations.map((violation: { rule: string }) => violation.rule),
      ["PRIV-1", "PRIV-2", "PRIV-3", "PRIV-4", "PRIV-5"],
    );
  });

  it("requires a reason, approver and valid future expiry for a single-line waiver", async function () {
    const { scanFileContent } = await loadPrivacyModule();
    const waived = [
      "// banyan:allow privacy -- synthetic test path; expires 2030-01-01; approved-by maintainer",
      'const p = "C:' + '\\Users\\example\\a.docx";',
    ].join("\n");
    assert.deepEqual(scanFileContent("fixture.ts", waived), []);
    const comment = waived.split("\n")[0];
    const sample = ["C:", "Users", "example"].join("\\");
    const wrapped = [comment, "assert.equal(", sample].join("\n");
    for (const file of [
      "test/example.test.ts",
      "tests-node/example.test.ts",
      "src/example.ts",
      "test/helper.ts",
    ]) {
      const violations = scanFileContent(file, wrapped);
      assert.lengthOf(violations, 1);
      assert.include(violations[0], { line: 3, rule: "PRIV-1" });
    }
    for (const invalid of [
      waived.replace("synthetic test path", " "),
      waived.replace("approved-by maintainer", "approved-by "),
    ]) {
      assert.lengthOf(scanFileContent("fixture.ts", invalid), 1);
    }
    assert.lengthOf(
      scanFileContent("fixture.ts", [comment, "", sample].join("\n")),
      1,
    );
    for (const date of ["2028-99-99", "2028-02-30"]) {
      assert.lengthOf(
        scanFileContent("fixture.ts", waived.replace("2030-01-01", date)),
        1,
      );
    }
    const expired = [
      "// banyan:allow privacy -- synthetic test path; expires 2020-01-01; approved-by maintainer",
      'const p = "C:' + '\\Users\\example\\a.docx";',
    ].join("\n");
    assert.lengthOf(scanFileContent("fixture.ts", expired), 1);
  });

  it("accepts a waiver directly above the fixture used by a wrapped assertion", async function () {
    const { scanFileContent } = await loadPrivacyModule();
    const content = [
      "// banyan:allow privacy -- synthetic test path; expires 2030-01-01; approved-by maintainer",
      'const sample = "C:' + '\\Users\\example\\a.docx";',
      "assert.equal(",
      "  sample,",
      "  expected,",
      ");",
    ].join("\n");
    assert.deepEqual(
      scanFileContent("tests-node/privacy.test.ts", content),
      [],
    );
  });

  it("scans only the text extension allowlist", async function () {
    const { validatePrivacy } = await loadPrivacyModule();
    const dir = mkdtempSync(path.join(tmpdir(), "banyan-privacy-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    try {
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Privacy Test");
      git("config", "user.email", "privacy@example.invalid");
      const leaked = 'path: "C:' + '\\Users\\alice\\a.docx"\n';
      writeFileSync(path.join(dir, "config.yml"), leaked);
      git("add", "-A");
      assert.deepEqual(validatePrivacy(dir), []);
      mkdirSync(path.join(dir, "src"), { recursive: true });
      writeFileSync(path.join(dir, "src/example.ts"), leaked);
      git("add", "-A");
      assert.lengthOf(validatePrivacy(dir), 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
