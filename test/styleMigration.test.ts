import { assert } from "chai";
import { config } from "../package.json";

describe("style migration guidance", function () {
  it("groups legacy files in a native prompt and leaves the core contract intact", async function () {
    this.timeout(30000);
    const plugin = (Zotero as Record<string, unknown>)[
      config.addonInstance
    ] as typeof addon;
    const id = `banyan-migration-${Date.now()}`;
    const dir = PathUtils.join(Zotero.DataDirectory.dir, "banyan");
    const path = PathUtils.join(dir, `${id}.js`);
    const brokenPath = PathUtils.join(dir, `${id}-broken.js`);
    const source = `
      const INFO = {
        id: "${id}", title: "Migration", description: "", citationType: "intext-citation",
        creator: [], tags: [], documentation: [], license: "MIT", updated: "2026-01-01"
      };
      const UI = { citation: [{ id: "old", label: "Old", type: "checkbox", value: true }] };
      const CITE_PARAMS = [{ id: "current", label: "Current", kind: "value", defaultValue: "" }];
      function generate() { return { citations: [], bibliography: [] }; }
    `;
    const messages: string[] = [];
    const observer: nsIObserver = {
      observe(subject, topic) {
        if (topic !== "domwindowopened") return;
        const win = subject as unknown as Window;
        win.addEventListener(
          "load",
          () => {
            const doc = win.document;
            if (
              doc.documentURI !== "chrome://global/content/commonDialog.xhtml"
            )
              return;
            const message = doc.documentElement.textContent ?? "";
            if (!message.includes(id)) return;
            messages.push(message);
            win.setTimeout(() => win.close(), 0);
          },
          { once: true },
        );
      },
    };

    Services.ww.registerNotification(observer);
    try {
      await IOUtils.writeUTF8(path, source);
      await IOUtils.writeUTF8(
        brokenPath,
        "const style = { INFO: {}, generate() {} };",
      );
      await plugin.api.reloadStyles();
      assert.lengthOf(messages, 1);
      assert.include(messages[0], `${id}.js`);
      assert.include(messages[0], `${id}-broken.js`);
      assert.include(messages[0], "UI.citation → CITATION_PARAMS");
      assert.include(messages[0], "style.generate → generate");
      assert.equal(await IOUtils.readUTF8(path), source);
      const declarations = await plugin.api.getParamDeclarations({
        id,
        title: "Migration",
      });
      assert.isEmpty(declarations.citation);
      assert.deepEqual(
        declarations.cite.map(({ id }) => id),
        ["current"],
      );
      await plugin.api.reloadStyles(true);
      assert.lengthOf(messages, 1);

      await IOUtils.writeUTF8(
        path,
        source.replace(/const UI = .*;/, "const style = { UI: { cite: [] } };"),
      );
      await plugin.api.reloadStyles(true);
      assert.lengthOf(messages, 2);
      assert.include(messages[1], "style.UI.cite → CITE_PARAMS");
      assert.notInclude(messages[1], `${id}-broken.js`);
    } finally {
      Services.ww.unregisterNotification(observer);
      await IOUtils.remove(path, { ignoreAbsent: true });
      await IOUtils.remove(brokenPath, { ignoreAbsent: true });
      await plugin.api.reloadStyles(true);
    }
    assert.isFalse(plugin.data.styles.migrationNotices.has(`${id}.js`));
    assert.isFalse(plugin.data.styles.migrationNotices.has(`${id}-broken.js`));
  });
});
