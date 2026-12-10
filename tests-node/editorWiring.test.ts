import { assert } from "chai";
import { withHardTimeout, AsyncTimeoutError } from "../src/utils/asyncTimeout";
import { loadTypeScriptModule } from "./helpers/moduleHarness";

type Harness = {
  api: Record<string, any>;
  unload: () => void;
};

function makeHarness(
  subprocess: any = { call: async () => ({}) },
  afterDeadline = () => {},
): Harness {
  let unload: (() => void) | undefined;
  const window = {
    closed: false,
    addEventListener(type: string, listener: () => void) {
      if (type === "unload") unload = listener;
    },
  };
  const document = {
    readyState: "loading",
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
    "../../utils/locale": { useL10n: () => ({}) },
    "../../modules/sandbox/items": { syncCitesWithLiveItems: noop },
    "../../utils/styleUpdated": { updateStyleCodeUpdatedTimestamp: noop },
    "../../modules/styles": {
      ensureDataDir: noop,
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
    setEditor(value) { editor = value; monaco = {}; },
    setLintOnce(value) { runLintOnce = value; },
    setActive(value) { activeLintProcess = value; },
    getState() { return { activeLintProcess, lintStopped, lintInFlight, lintDirty }; }
  };`;
  const { context } = loadTypeScriptModule("src/dialogs/styleEditor/index.ts", {
    require: modules,
    globals: {
      window,
      document,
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
  return { api: (context as any).__editorTest, unload: unload! };
}

describe("style editor wiring", function () {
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
