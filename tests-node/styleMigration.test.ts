import { assert } from "chai";
import { getStyleMigrationHints } from "../src/modules/styleMigration";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

describe("legacy style declarations", function () {
  it("recognizes the two released UI scopes without evaluating code", async function () {
    for (const keyword of ["const", "let", "var"]) {
      assert.deepEqual(
        await getStyleMigrationHints(
          `${keyword} other = 1, UI /* old */ = makeControls(); throw new Error();`,
        ),
        ["UI.citation → CITATION_PARAMS", "UI.cite → CITE_PARAMS"],
      );
    }
  });

  it("ignores intermediate names that never shipped in a stable release", async function () {
    assert.isEmpty(
      await getStyleMigrationHints(`
      const CITATION_CONTROLS = { citation: [], cite: [] };
      const CITATION_PARAM_CONTROLS = [], CITE_PARAM_CONTROLS = [];
      const FIELD_PRESETS = [];
      const style = { CITATION_CONTROLS, FIELD_PRESETS };
    `),
    );
  });

  it("reports the old style object fallback only for missing top-level exports", async function () {
    assert.deepEqual(
      await getStyleMigrationHints(`
      const INFO = {};
      const style = { INFO, "UI": { cite: [] }, generate() {} };
    `),
      ["style.UI.cite → CITE_PARAMS", "style.generate → generate"],
    );
  });

  it("ignores current scripts, comments, strings, properties and local bindings", async function () {
    assert.isEmpty(
      await getStyleMigrationHints(`
      // const UI = {};
      /* var UI = {}; */
      const INFO = { title: "const UI = {}", UI: {} };
      const example = \`let UI = {};\`;
      const pattern = /const UI/;
      const STYLE_OPTIONS = [], CITATION_PARAMS = [], CITE_PARAMS = [];
      const ITEM_FIELD_PRESETS = [], ITEM_FIELD_VALIDATORS = {};
      const style = { italic: true };
      function generate() { const UI = {}; return UI; }
      { let UI = {}; }
    `),
    );
    assert.isEmpty(await getStyleMigrationHints("const UI = {"));
    assert.isEmpty(
      await getStyleMigrationHints('const UI = { color: "#222" };'),
    );
  });

  it("opens only this branch's tutorial on an explicit request", function () {
    const urls: string[] = [];
    const messages: string[] = [];
    let choice = 1;
    const { exports: api } = loadTypeScriptModule<{
      promptStyleMigration(files: Map<string, string[]>): void;
    }>("src/modules/styleMigration.ts", {
      globals: {
        Zotero: {
          launchURL: (url: string) => urls.push(url),
          Prompt: {
            confirm({ text, defaultButton }: Zotero.PromptConfirmOptions) {
              assert.equal(defaultButton, 1);
              messages.push(text);
              return choice;
            },
          },
        },
      },
      require: {
        "../utils/window": { getTopWindow: () => null },
        "../utils/locale": {
          useL10n: () => (key: string, options?: object) =>
            key + JSON.stringify(options),
        },
        "../utils/logger": { createLogger: () => ({ error: assert.fail }) },
      },
    });
    const files = new Map([["old.js", ["UI.cite → CITE_PARAMS"]]]);
    api.promptStyleMigration(new Map());
    api.promptStyleMigration(files);
    assert.lengthOf(messages, 1);
    assert.include(messages[0], "old.js");
    assert.include(messages[0], "UI.cite → CITE_PARAMS");
    assert.isEmpty(urls);
    choice = 0;
    api.promptStyleMigration(files);
    assert.deepEqual(urls, [
      "https://github.com/jiaojiaodubai/banyan/blob/0.6.0-beta/docs/Style%20Develop%20Tutorial.MD",
    ]);
  });
});
