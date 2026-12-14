import { defineConfig } from "zotero-plugin-scaffold";
import { execFileSync } from "node:child_process";
import { isCI } from "std-env";
import pkg from "./package.json";

const runtimeEnvironment =
  process.env.NODE_ENV === "production" ? "production" : "development";

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  xpiName: pkg.config.addonRef,
  updateURL: `https://github.com/{{owner}}/{{repo}}/releases/download/release/${
    pkg.version.includes("-") ? "update-beta.json" : "update.json"
  }`,
  xpiDownloadLink:
    "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",

  build: {
    assets: ["addon/**/*.*"],
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: JSON.stringify(runtimeEnvironment),
        },
        bundle: true,
        target: "firefox140",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
      // Build dialog window scripts (exclude development-only helpers)
      {
        entryPoints: [
          { in: "src/dialogs/styleDialog.ts", out: "styleDialog" },
          { in: "src/dialogs/styleEditor/index.ts", out: "styleEditor" },
          { in: "src/dialogs/citationDialog.ts", out: "citationDialog" },
          {
            in: "src/dialogs/bibliographyDialog.ts",
            out: "bibliographyDialog",
          },
          {
            in: "src/dialogs/richTextDialog.ts",
            out: "richTextDialog",
          },
          {
            in: "src/dialogs/createOutputDialog.ts",
            out: "createOutputDialog",
          },
          {
            in: "src/dialogs/presetValueDialog.ts",
            out: "presetValueDialog",
          },
          {
            in: "src/dialogs/extraValueColumnDialog.ts",
            out: "extraValueColumnDialog",
          },
          {
            in: "src/dialogs/multilingualItemDialog.ts",
            out: "multilingualItemDialog",
          },
          {
            in: "src/dialogs/itemEditorDialog.ts",
            out: "itemEditorDialog",
          },
          {
            in: "src/dialogs/itemFieldValidatorDialog.ts",
            out: "itemFieldValidatorDialog",
          },
          {
            in: "src/dialogs/documentItemsDialogPage.ts",
            out: "documentItemsDialogPage",
          },
        ],
        define: {
          __env__: JSON.stringify(runtimeEnvironment),
        },
        bundle: true,
        target: "firefox140",
        outdir: ".scaffold/build/addon/content/scripts",
        entryNames: "[name]",
      },
    ],
  },

  test: {
    waitForPlugin: `() => Zotero.${pkg.config.addonInstance}.data.initialized`,
  },

  release: {
    bumpp: {
      // Ask interactively for the next version when releasing locally.
      release: "prompt",
      // Include all changes (tracked plus untracked files) in the release
      // commit; release:postbump's final strict preflight guarantees only
      // allowed paths remain before bumpp's `git add --all`.
      all: true,
      // CI verifies the production-tested XPI; locally reassemble the
      // integrations, recheck the full front-end receipt, then build with the
      // freshly bumped version before committing/tagging.
      execute: isCI ? "pnpm verify:prod" : "pnpm release:postbump",
    },
    github: {
      // Create the GitHub Release + upload XPI/update manifests in CI only;
      // locally `pnpm release` just bumps, commits, tags and pushes.
      enable: "ci",
      updater: "release",
    },
    hooks: {
      "release:push": () => {
        if (isCI) {
          execFileSync(
            process.execPath,
            ["scripts/verifyProductionReceipt.mjs"],
            {
              stdio: "inherit",
            },
          );
        }
      },
    },
  },

  // If you need to see a more detailed log, uncomment the following line:
  // logLevel: "trace",
});
