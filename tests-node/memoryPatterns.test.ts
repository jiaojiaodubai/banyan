import { assert } from "chai";
import { analyzeSource } from "../scripts/checkMemoryPatterns.mjs";

type Severity = "error" | "warning";

interface Issue {
  file: string;
  code: string;
  severity: Severity;
  line: number;
  column: number;
  message: string;
}

interface Analysis {
  file: string;
  issues: Issue[];
}

function analyze(code: string, filename = "sample.ts"): Issue[] {
  return (analyzeSource(code, filename) as Analysis).issues;
}

describe("memory pattern checks", function () {
  describe("await-unload", function () {
    it("flags an unload listener registered after the first await", function () {
      const issues = analyze(`
async function init(win: Window) {
  await load();
  win.addEventListener("unload", () => {});
}
`);

      assert.lengthOf(issues, 1);
      const [issue] = issues;
      assert.equal(issue.code, "await-unload");
      assert.equal(issue.severity, "error");
      assert.equal(issue.line, 4);
      assert.equal(issue.column, 3);
      assert.equal(issue.message.includes("§3.1"), true);
    });

    it("accepts a listener registered before the first await", function () {
      const issues = analyze(`
async function init(win: Window) {
  win.addEventListener("unload", () => {});
  await load();
}
`);

      assert.lengthOf(issues, 0);
    });

    it("accepts listeners in non-async functions", function () {
      const issues = analyze(`
function init(win: Window) {
  win.addEventListener("unload", () => {});
  load();
}
`);

      assert.lengthOf(issues, 0);
    });

    it("does not flag a registration that belongs to a nested function", function () {
      const issues = analyze(`
async function outer(win: Window) {
  await load();
  function register() {
    win.addEventListener("unload", () => {});
  }
  register();
}
`);

      assert.lengthOf(
        issues,
        0,
        "a nested function owns its own registration lifetime",
      );
    });

    it("does not leak the outer await into a nested async function", function () {
      const issues = analyze(`
async function outer(win: Window) {
  await load();
  const register = async () => {
    win.addEventListener("unload", () => {});
    await later();
  };
  await register();
}
`);

      assert.lengthOf(
        issues,
        0,
        "the nested async function's first await comes after the registration",
      );
    });

    it("flags single-quoted and template-literal unload listeners", function () {
      const issues = analyze(`
async function single(win: Window) {
  await load();
  win.addEventListener('unload', () => {});
}
async function template(win: Window) {
  await load();
  win.addEventListener(\`unload\`, () => {});
}
`);

      assert.deepEqual(
        issues.map((issue) => issue.code),
        ["await-unload", "await-unload"],
      );
    });

    it("reports each offending registration in one function", function () {
      const issues = analyze(`
async function init(win: Window) {
  await load();
  win.addEventListener("unload", onWindowUnload);
  document.addEventListener("unload", onDocumentUnload);
}
`);

      assert.deepEqual(
        issues.map((issue) => issue.line),
        [4, 5],
      );
    });

    it("treats for-await as a suspension point", function () {
      const issues = analyze(`
async function init(win: Window) {
  for await (const entry of entries) {
    visit(entry);
  }
  win.addEventListener("unload", () => {});
}
`);

      assert.deepEqual(
        issues.map((issue) => issue.code),
        ["await-unload"],
      );
    });

    it("flags async methods but accepts registration before their await", function () {
      const before = analyze(`
class Dialog {
  async init(win: Window) {
    win.addEventListener("unload", () => {});
    await load();
  }
}
`);
      assert.lengthOf(before, 0);

      const after = analyze(`
class Dialog {
  async init(win: Window) {
    await load();
    win.addEventListener("unload", () => {});
  }
}
`);
      assert.deepEqual(
        after.map((issue) => issue.code),
        ["await-unload"],
      );
    });

    it("ignores events other than unload", function () {
      const issues = analyze(`
async function init(win: Window) {
  await load();
  win.addEventListener("pagehide", () => {});
  win.addEventListener("unloads", () => {});
}
`);

      assert.lengthOf(issues, 0);
    });

    it("honors the line whitelist", function () {
      const issues = analyze(`
async function init(win: Window) {
  await load();
  win.addEventListener("unload", () => {}); // memory: ok
}
`);

      assert.lengthOf(issues, 0);
    });
  });

  describe("module-map-no-eviction", function () {
    it("warns about a module-level Map without eviction", function () {
      const issues = analyze(`
const previews = new Map<string, string>();
previews.set("a", "b");
`);

      assert.lengthOf(issues, 1);
      const [issue] = issues;
      assert.equal(issue.code, "module-map-no-eviction");
      assert.equal(issue.severity, "warning");
      assert.equal(issue.line, 2);
      assert.include(issue.message, "previews");
      assert.include(issue.message, "§4.3");
    });

    it("accepts a Map that has a delete path", function () {
      const issues = analyze(`
const previews = new Map<string, string>();
previews.set("a", "b");
function drop(id: string): void {
  previews.delete(id);
}
`);

      assert.lengthOf(issues, 0);
    });

    it("accepts a Map that is cleared", function () {
      const issues = analyze(`
const previews = new Map<string, string>();
previews.clear();
`);

      assert.lengthOf(issues, 0);
    });

    it("accepts a Map bounded by a size comparison", function () {
      const issues = analyze(`
const MAX_PREVIEWS = 32;
const previews = new Map<string, string>();
function trim(): void {
  while (previews.size > MAX_PREVIEWS) {
    const oldest = previews.keys().next().value;
    if (oldest === undefined) return;
    previews.delete(oldest);
  }
}
`);

      assert.lengthOf(issues, 0);
    });

    // A limit constant that nothing compares against the map does not bound
    // it. The old rule accepted any identifier named like a bound, so an
    // unrelated Math.max() excused every Map in the file.
    it("does not accept an unrelated limit identifier as eviction", function () {
      const issues = analyze(`
const MAX_PREVIEWS = 32;
const previews = new Map<string, string>();
const padding = Math.max(1, 2);
`);

      assert.sameMembers(
        issues.map((issue) => issue.code),
        ["module-map-no-eviction"],
      );
    });

    it("detects a Map hidden behind a type assertion", function () {
      const issues = analyze(`
const previews = new Map() as Map<string, string>;
`);

      assert.sameMembers(
        issues.map((issue) => issue.code),
        ["module-map-no-eviction"],
      );
    });

    it("accepts an exported Map with an explicit clear", function () {
      const issues = analyze(`
export const cache = new Map<string, string>();
cache.clear();
`);

      assert.lengthOf(issues, 0);
    });

    it("suppresses a whole file with the allow directive and a reason", function () {
      const issues = analyze(`
/* memory: allow-module-map -- one entry per open main window */
const previews = new Map<string, string>();
`);

      assert.lengthOf(issues, 0);
    });

    it("rejects the allow directive when the reason is missing", function () {
      const issues = analyze(`
/* memory: allow-module-map */
const previews = new Map<string, string>();
`);

      assert.sameMembers(
        issues.map((issue) => issue.code),
        ["memory-directive-without-reason", "module-map-no-eviction"],
      );
    });

    it("suppresses one declaration with the line whitelist", function () {
      const issues = analyze(
        `const previews = new Map<string, string>(); // memory: ok`,
      );

      assert.lengthOf(issues, 0);
    });

    it("does not warn about WeakMap, Set, or function-local maps", function () {
      const issues = analyze(`
const weak = new WeakMap<object, string>();
const notMap = new Set<string>();
function make(): Map<string, string> {
  let local = new Map<string, string>();
  local.set("a", "b");
  return local;
}
`);

      assert.lengthOf(issues, 0);
    });

    // `let` at module scope is the same long-lived container as `const`; only
    // the binding's mutability differs.
    it("warns about a module-level let Map", function () {
      const issues = analyze(`
let cache: Map<string, string> = new Map();
`);

      assert.sameMembers(
        issues.map((issue) => issue.code),
        ["module-map-no-eviction"],
      );
    });

    it("does not treat Map used as a type as a declaration", function () {
      const issues = analyze(`
type Key = Map<string, string>;
interface Holder {
  entries: Map<string, string>;
}
`);

      assert.lengthOf(issues, 0);
    });

    it("suppresses the by-design module map of a centrally allowlisted file", function () {
      const issues = analyze(
        "const drafts = new Map<string, string>();",
        "src/dialogs/createOutputDialog.ts",
      );

      assert.lengthOf(issues, 0);
    });

    it("does not apply the central allowlist to other files", function () {
      const issues = analyze(
        "const drafts = new Map<string, string>();",
        "src/dialogs/otherDialog.ts",
      );

      assert.deepEqual(
        issues.map((issue) => issue.code),
        ["module-map-no-eviction"],
      );
    });
  });

  describe("analyzeSource", function () {
    it("returns the filename it was given", function () {
      const result = analyzeSource(
        "const cache = new Map();",
        "src/modules/example.ts",
      ) as Analysis;

      assert.equal(result.file, "src/modules/example.ts");
      assert.equal(result.issues[0].file, "src/modules/example.ts");
    });

    it("returns no issues for clean code", function () {
      assert.lengthOf(analyze("export const value = 1;\n"), 0);
    });
  });
});
