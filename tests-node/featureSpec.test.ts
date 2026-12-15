import { assert } from "chai";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkFeature, createFeature } from "../scripts/featureSpec.mjs";

describe("local feature records", function () {
  let root: string;
  const key = "STYLE_MIGRATION";

  beforeEach(function () {
    root = mkdtempSync(path.join(tmpdir(), "banyan-feature-"));
  });

  afterEach(function () {
    rmSync(root, { recursive: true, force: true });
  });

  it("creates a local record without overwriting other files", function () {
    assert.throws(() => checkFeature(key, root), /ENOENT/);
    assert.throws(() => createFeature("../ESCAPE", root), /uppercase/);
    assert.throws(() => createFeature("README", root), /uppercase/);
    const file = createFeature(key, root);
    assert.equal(file, path.join(root, "dev", "features", key + ".md"));
    writeFileSync(file, "preserve my edits");
    assert.throws(() => createFeature(key, root), /EEXIST/);
    assert.equal(readFileSync(file, "utf8"), "preserve my edits");
  });

  it("requires filled sections including evidence, tradeoffs and acceptance", function () {
    const file = createFeature(key, root);
    const template = readFileSync(file, "utf8");
    const errors = checkFeature(key, root).join("\n");
    for (const heading of ["需求背景", "事实调研", "方案与决策", "验收"]) {
      assert.include(errors, heading);
    }
    const filled = template.replace(/\{\{.*?\}\}/gs, "Fixture content.");
    writeFileSync(file, filled + "\n```md\n## 2. Example\n```\n");
    assert.deepEqual(checkFeature(key, root), []);
    writeFileSync(file, filled.replace("## 2.", "## 3."));
    assert.lengthOf(checkFeature(key, root), 2);
    writeFileSync(
      file,
      filled.replace("Fixture content.", "### Heading\n<!-- empty -->"),
    );
    assert.lengthOf(checkFeature(key, root), 1);
    writeFileSync(file, filled + "\n- TODO: revisit\n");
    assert.include(checkFeature(key, root).join("\n"), "when, why");
  });
});
