import { assert } from "chai";
import { withHardTimeout, AsyncTimeoutError } from "../src/utils/asyncTimeout";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

type Harness = {
  api: Record<string, any>;
  unload: () => void;
  lint: {
    automatic: boolean;
    consent: boolean;
    prompts: number;
    installs: number;
    timer: (() => void) | null;
    checked: boolean;
    cleared: number;
    reads: number;
    exists: () => Promise<boolean>;
  };
};

function makeHarness(
  subprocess: any = { call: async () => ({}) },
  afterDeadline = () => {},
): Harness {
  let unload: (() => void) | undefined;
  const lint: Harness["lint"] = {
    automatic: false,
    consent: false,
    prompts: 0,
    installs: 0,
    timer: null,
    checked: false,
    cleared: 0,
    reads: 0,
    exists: async () => true,
  };
  const window = {
    closed: false,
    setTimeout(callback: () => void) {
      lint.timer = callback;
      return 1;
    },
    clearTimeout() {
      lint.timer = null;
    },
    addEventListener(type: string, listener: () => void) {
      if (type === "unload") unload = listener;
    },
  };
  const document = {
    readyState: "loading",
    getElementById(id: string) {
      if (id === "menu-run-auto-lint") {
        return {
          setAttribute: () => (lint.checked = true),
          removeAttribute: () => (lint.checked = false),
        };
      }
      if (id === "output-lint-view") {
        return {
          classList: { toggle() {} },
          replaceChildren: () => lint.cleared++,
          appendChild() {},
        };
      }
      return null;
    },
    createElement: () => ({ style: {}, classList: { add() {}, remove() {} } }),
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { appendChild() {} },
  };
  const noop = () => {};
  const modules: Record<string, unknown> = {
    "@banyan/core/validation/paramValues": {
      resolveStyleOptionState: () => ({}),
    },
    "@banyan/core/richText/richText": {
      emptyRichText: () => ({}),
      normalizeRichText: (v: unknown) => v,
    },
    "@banyan/core/richText/html": { parseBanyanEntryLink: noop },
    "@banyan/core/items/fields": { getItemDisplayLabel: noop },
    "zotero-plugin-toolkit": { VirtualizedTableHelper: class {} },
    "../../modules/sandbox": {
      createStyle: noop,
      formatStyleMessageLocation: noop,
    },
    "../../ui/parameterPanel": {
      createXULElementCompat: noop,
      ParameterPanel: class {},
      parameterDefaultValue: noop,
    },
    "../../modules/styleEditor": {
      getStyleEditorAssets: async () => ({}),
      parseStyleEditorJSCompilerOptions: noop,
    },
    "../../ui/richTextFragment": { renderRichTextToFragment: noop },
    "../../utils/locale": { useL10n: () => (key: string) => key },
    "../../utils/prefs": {
      getPref(key: string) {
        assert.equal(key, "styleEditorAutoLint");
        return lint.automatic;
      },
      setPref(key: string, value: boolean) {
        assert.equal(key, "styleEditorAutoLint");
        lint.automatic = value;
      },
    },
    "../../modules/sandbox/items": { syncCitesWithLiveItems: noop },
    "../../utils/styleUpdated": { updateStyleCodeUpdatedTimestamp: noop },
    "../../modules/styles": {
      ensureDataDir: async () => "/tmp/banyan",
      readStyleFile: noop,
      resolveStyleWriteTargetForId: noop,
      writeStyleFile: noop,
    },
    "./snippets": { parseStyleSnippets: noop },
    "./runtimeErrors": {
      formatRuntimeErrorDetails: noop,
      getErrorDebugString: String,
    },
    "../../utils/logger": {
      createLogger: () => ({
        debug: noop,
        info: noop,
        warn: noop,
        error: noop,
      }),
    },
    "../../utils/asyncTimeout": {
      withHardTimeout: (
        promise: Promise<unknown>,
        timeoutMs: number,
        cleanup?: () => void,
      ) => {
        assert.equal(timeoutMs, 10_000);
        return withHardTimeout(promise, 20, () => {
          cleanup?.();
          afterDeadline();
        });
      },
      AsyncTimeoutError,
    },
  };
  const appendSource = `globalThis.__editorTest = {
    runLint, runESLintWithStrategy, terminateActiveLint,
    runRuntimeAction, scheduleAutoLint, syncAutoLintMenu,
    setEditor(value, markerWriter = () => {}) {
      editor = value;
      monaco = { editor: { setModelMarkers: markerWriter } };
    },
    setLintOnce(value) { runLintOnce = value; },
    setActive(value) { activeLintProcess = value; },
    getState() { return { activeLintProcess, lintStopped, lintInFlight, lintDirty }; }
  };`;
  const { context } = loadTypeScriptModule("src/dialogs/styleEditor/index.ts", {
    require: modules,
    globals: {
      window,
      document,
      addon: { data: { config: { addonName: "Banyan" } } },
      IOUtils: {
        exists: () => {
          lint.reads++;
          return lint.exists();
        },
      },
      Services: {
        prompt: {
          confirm: () => {
            lint.prompts++;
            return lint.consent;
          },
          confirmEx: () => {
            lint.installs++;
            return 2;
          },
        },
      },
      HTMLElement: class {},
      HTMLDivElement: class {},
      Event: class {},
      CustomEvent: class {},
      CSS: { escape: (v: string) => v },
      ChromeUtils: { importESModule: () => ({ Subprocess: subprocess }) },
      Zotero: { DataDirectory: { dir: "/tmp" }, isWin: false },
      PathUtils: { join: (...parts: string[]) => parts.join("/") },
    },
    appendSource,
  });
  return { api: (context as any).__editorTest, unload: unload!, lint };
}

describe("style editor wiring", function () {
  const model = { getModel: () => ({}), getValue: () => "style text" };

  it("keeps edits silent by default and asks before manual execution", async function () {
    const h = makeHarness();
    h.api.setEditor(model);
    const runs: number[] = [];
    h.api.setLintOnce(async () => runs.push(1));
    h.api.scheduleAutoLint();
    assert.isNull(h.lint.timer);
    assert.equal(h.lint.prompts + h.lint.reads, 0);
    await h.api.runRuntimeAction("run.formatLint");
    assert.isEmpty(runs);
    h.lint.consent = true;
    await h.api.runRuntimeAction("run.formatLint");
    await h.api.runRuntimeAction("run.formatLint");
    assert.lengthOf(runs, 2);
    assert.equal(h.lint.prompts, 2);
    assert.isFalse(h.lint.automatic);
  });

  it("requires opt-in even with ESLint installed and cancels work on opt-out", async function () {
    const h = makeHarness();
    const markers: unknown[] = [];
    h.api.setEditor(model, (_m: unknown, _owner: string, next: unknown) =>
      markers.push(next),
    );
    h.api.setLintOnce(async () => {});
    await h.api.runRuntimeAction("run.toggleAutoLint");
    assert.isFalse(h.lint.checked);
    assert.isFalse(h.lint.automatic);
    h.lint.consent = true;
    await h.api.runRuntimeAction("run.toggleAutoLint");
    assert.isTrue(h.lint.checked);
    assert.isTrue(h.lint.automatic);
    h.api.scheduleAutoLint();
    assert.isFunction(h.lint.timer);
    let killed = 0;
    h.api.setActive({ kill: async () => killed++ });
    const previousClears = h.lint.cleared;
    await h.api.runRuntimeAction("run.toggleAutoLint");
    assert.equal(killed, 1);
    assert.isNull(h.lint.timer);
    assert.isFalse(h.lint.automatic);
    assert.isFalse(h.lint.checked);
    assert.isAbove(h.lint.cleared, previousClears);
    assert.deepEqual(markers.at(-1), []);
  });

  it("honors the saved setting and ignores a lookup completing after opt-out", async function () {
    let spawned = 0;
    const h = makeHarness({ call: async () => spawned++ });
    h.lint.automatic = true;
    h.api.setEditor(model);
    h.api.syncAutoLintMenu();
    assert.isTrue(h.lint.checked);
    let release!: (exists: boolean) => void;
    h.lint.exists = () => new Promise((resolve) => (release = resolve));
    const pending = h.api.runLint();
    await h.api.runRuntimeAction("run.toggleAutoLint");
    release(false);
    await pending;
    assert.equal(h.lint.prompts + h.lint.installs + spawned, 0);
  });

  it("lets a manual request retry after missing ESLint was dismissed", async function () {
    const h = makeHarness();
    h.lint.consent = true;
    h.lint.exists = async () => false;
    h.api.setEditor(model);
    await h.api.runRuntimeAction("run.formatLint");
    await h.api.runRuntimeAction("run.formatLint");
    assert.equal(h.lint.installs, 2);
    assert.isFalse(h.lint.automatic);
  });

  it("clears manual diagnostics on the next edit without running ESLint again", async function () {
    const inputs: string[] = [];
    const output = ["[]", ""];
    const h = makeHarness({
      call: async () => ({
        stdin: {
          write: async (source: string) => inputs.push(source),
          close: async () => {},
        },
        stdout: { readString: async () => output.shift() },
        stderr: { readString: async () => null },
        wait: async () => ({ exitCode: 0 }),
        exitCode: 0,
      }),
    });
    h.lint.consent = true;
    h.api.setEditor(model);
    await h.api.runRuntimeAction("run.formatLint");
    assert.deepEqual(inputs, ["style text"]);
    const before = h.lint.cleared;
    h.api.scheduleAutoLint();
    assert.equal(h.lint.cleared, before + 1);
    assert.isNull(h.lint.timer);
  });

  it("serializes real lint runs and coalesces a queued request", async function () {
    const h = makeHarness();
    h.api.setEditor({ getModel: () => ({}), getValue: () => "" });
    let release!: () => void;
    const runs: number[] = [];
    h.api.setLintOnce(async () => {
      runs.push(runs.length + 1);
      if (runs.length === 1)
        await new Promise<void>((resolve) => (release = resolve));
    });
    const first = h.api.runLint();
    await h.api.runLint();
    await h.api.runLint();
    release();
    await first;
    assert.deepEqual(runs, [1, 2]);
  });

  it("uses the actual timeout wrapper and kills a hung subprocess", async function () {
    let killed = 0;
    const proc = {
      stdin: { write: async () => {}, close: async () => {} },
      stdout: { readString: async () => "" },
      stderr: { readString: async () => "" },
      wait: () => new Promise(() => {}),
      kill: async () => {
        killed += 1;
      },
    };
    let killsAtDeadline = 0;
    const h = makeHarness({ call: async () => proc }, () => {
      killsAtDeadline = killed;
    });
    const result = await h.api.runESLintWithStrategy({
      runId: 0,
      code: "",
      strategy: { commandPath: "eslint", reason: "test" },
      eslintConfigPath: "config",
      banyanDir: "/tmp",
    });
    assert.match(result.errorMessage, /timed out/i);
    assert.equal(killsAtDeadline, 1);
  });

  it("runs the registered unload handler and kills active lint", async function () {
    let killed = 0;
    const proc = {
      kill: async () => {
        killed += 1;
      },
    };
    const h = makeHarness();
    h.api.setActive(proc);
    h.unload();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(killed, 1);
    assert.isTrue(h.api.getState().lintStopped);
  });

  it("kills a process that resolves after unload before writing stdin", async function () {
    let resolveSpawn!: (value: any) => void;
    let writes = 0;
    let killed = 0;
    const h = makeHarness({
      call: () => new Promise((resolve) => (resolveSpawn = resolve)),
    });
    const pending = h.api.runESLintWithStrategy({
      runId: 0,
      code: "source",
      strategy: { commandPath: "eslint", reason: "test" },
      eslintConfigPath: "config",
      banyanDir: "/tmp",
    });
    h.unload();
    resolveSpawn({
      stdin: {
        write: async () => {
          writes += 1;
        },
        close: async () => {},
      },
      kill: async () => {
        killed += 1;
      },
    });
    await pending;
    assert.equal(writes, 0);
    assert.equal(killed, 1);
  });
});
