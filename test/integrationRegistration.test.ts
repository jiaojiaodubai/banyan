import { assert } from "chai";
import { readWpsRegistration } from "../src/modules/integration";
import {
  fileMatches,
  replaceIntegration,
} from "../src/modules/integrationFiles";

describe("integration files in Zotero", function () {
  it("updates only Banyan's local WPS registration without re-enabling it", function () {
    const xml = `<jsplugins>
      <jsplugin name="Other" type="wps" url="Other_1.0.0"/>
      <jsplugin name="Banyan" type="wps" url="Banyan_1.0.0" version="1.0.0" enable="disable"/>
    </jsplugins>`;
    const result = readWpsRegistration(xml, "publish.xml").render({
      name: "Banyan",
      version: "1.1.0",
      dir: "WPS/Banyan_1.1.0",
      files: {},
    });
    const doc = new DOMParser().parseFromString(result, "text/xml");
    const node = doc.querySelector('[name="Banyan"]');
    assert.equal(node?.getAttribute("enable"), "disable");
    assert.equal(node?.getAttribute("url"), "Banyan_1.1.0");
    const removed = readWpsRegistration(result, "publish.xml").render(null);
    assert.notInclude(removed, "Banyan");
    assert.include(removed, "Other_1.0.0");
  });

  it("rechecks the installed bytes and restores the old file on a failed switch", async function () {
    const parent = await IOUtils.createUniqueDirectory(
      Zotero.DataDirectory.dir,
      "banyan-integration-test",
    );
    try {
      const path = PathUtils.join(parent, "template");
      await IOUtils.writeUTF8(path, "checked word contents");
      let reachedRegistration = false;
      try {
        await replaceIntegration({
          parent,
          previous: [path],
          checkPrevious: async (backup) => {
            assert.isTrue(
              await fileMatches(backup, {
                size: 21,
                sha256:
                  "187b5035dba12d4ca45c4ff80573b53fe4e72e68a51db4f8f309f631a7afbc74",
              }),
            );
          },
          next: {
            target: path,
            stage: async (staged) => {
              await IOUtils.writeUTF8(staged, "update");
            },
            matches: async (staged) =>
              (await IOUtils.readUTF8(staged)) === "update",
          },
          register: async () => {
            reachedRegistration = true;
            throw new Error("simulated failure");
          },
        });
        assert.fail("Expected registration to fail");
      } catch (error) {
        assert.include(String(error), "simulated failure");
      }
      assert.isTrue(reachedRegistration);
      assert.equal(await IOUtils.readUTF8(path), "checked word contents");
      assert.deepEqual(await IOUtils.getChildren(parent), [path]);
    } finally {
      await IOUtils.remove(parent, { recursive: true });
    }
  });
});
