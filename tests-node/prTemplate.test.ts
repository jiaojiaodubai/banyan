import { assert } from "chai";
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
const TEMPLATE = ".github/pull_request_template.md";

async function loadTemplateModule() {
  return import("../scripts/checkPrTemplate.mjs");
}

function makeFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "banyan-pr-"));
  mkdirSync(path.join(root, ".github"), { recursive: true });
  copyFileSync(path.join(ROOT, TEMPLATE), path.join(root, TEMPLATE));
  return root;
}

describe("pull request template (J1)", function () {
  this.timeout(10000);

  it("accepts the checked-in template", async function () {
    const { validatePrTemplate } = await loadTemplateModule();
    assert.deepEqual(validatePrTemplate(ROOT), []);
  });

  it("rejects a missing required section", async function () {
    const fixture = makeFixture();
    try {
      const file = path.join(fixture, TEMPLATE);
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          "## Tradeoffs",
          "## Tradeoffs moved",
        ),
      );
      const { validatePrTemplate } = await loadTemplateModule();
      assert.isNotEmpty(validatePrTemplate(fixture));
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("rejects a template over the line budget", async function () {
    const fixture = makeFixture();
    try {
      const file = path.join(fixture, TEMPLATE);
      writeFileSync(
        file,
        `${readFileSync(file, "utf8")}\n${"- filler\n".repeat(20)}`,
      );
      const { validatePrTemplate } = await loadTemplateModule();
      assert.isNotEmpty(validatePrTemplate(fixture));
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
