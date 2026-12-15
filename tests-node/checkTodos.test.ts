import { assert } from "chai";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkTodos, scanTodos } from "../scripts/checkTodos.mjs";

const task = [
  "TODO: Drop the creator cast.",
  "When: setCreator accepts originalCreator.",
  "Why: The pinned types omit this role.",
];

describe("bounded TODO comments", function () {
  it("reports a file header once and checks each adjacent task separately", function () {
    const text = [...task, "TODO: clean up", ...task]
      .map((line) => "// " + line)
      .join("\r\n");
    const tasks = scanTodos("fixture.ts", text);
    assert.lengthOf(tasks, 3);
    assert.deepInclude(tasks[0], {
      line: 1,
      action: "Drop the creator cast.",
      when: "setCreator accepts originalCreator.",
      why: "The pinned types omit this role.",
      invalid: [],
    });
    assert.deepInclude(tasks[1], { line: 4, invalid: ["when", "why"] });
    assert.deepInclude(tasks[2], { line: 5, invalid: [] });
  });

  it("finds inline, JSDoc and end-of-file comments without matching script data", function () {
    const text = [
      'const sample = "// TODO: example";',
      "const style = `",
      "// TODO: in an embedded style",
      "`;",
      "const re = /TODO: foo/; // fixme: missing a condition",
      "/**",
      " * @todo: Narrow the data",
      " * When: API v2 ships",
      " * Why: v1 lacks the field",
      " */",
      "function f() { /* TODO(team): legacy */ }",
      "// TODO: last task",
    ].join("\n");
    const tasks = scanTodos("tool.mjs", text);
    assert.lengthOf(tasks, 4);
    assert.deepInclude(tasks[0], { line: 5, invalid: ["when", "why"] });
    assert.deepInclude(tasks[1], { line: 7, invalid: [] });
    assert.deepInclude(tasks[2], {
      line: 11,
      invalid: ["action", "when", "why"],
    });
    assert.equal(tasks[3].line, 12);
  });

  it("rejects empty, placeholder, and disconnected fields", function () {
    for (const value of [
      "",
      "...",
      "TBD",
      "later",
      "以后再说",
      "<trigger>",
      "#343",
    ]) {
      const text =
        "// TODO: " + value + "\n// When: " + value + "\n// Why: " + value;
      assert.deepEqual(scanTodos("bad.ts", text)[0].invalid, [
        "action",
        "when",
        "why",
      ]);
    }
    const text =
      "// TODO: Remove cast\nconst x = 1;\n// When: v2\n// Why: API missing";
    assert.deepEqual(scanTodos("bad.ts", text)[0].invalid, ["when", "why"]);
  });

  it("checks resource comments and Markdown tasks outside fenced examples", function () {
    const markdown = [
      "Discuss TODO markers.",
      "```ts",
      "TODO: sample",
      "```",
      "- [ ] TODO: 补齐类型",
      "  When: 上游增加字段",
      "  Why: 目前缺声明",
    ].join("\n");
    const tasks = scanTodos("notes.MD", markdown);
    assert.lengthOf(tasks, 1);
    assert.deepInclude(tasks[0], { line: 5, invalid: [] });
    for (const [file, snippet] of [
      ["style.css", "/* TODO: document */"],
      ["dialog.xhtml", "<!-- TODO: document -->"],
      ["strings.ftl", "message = TODO\n# TODO: document"],
      [".githooks/commit-msg", "# TODO: document"],
    ]) {
      const entries = scanTodos(file, snippet);
      assert.lengthOf(entries, 1);
      assert.deepEqual(entries[0].invalid, ["when", "why"]);
    }
  });

  it("checks tracked and new files but leaves ignored data out", function () {
    const cwd = mkdtempSync(path.join(tmpdir(), "banyan-todos-"));
    try {
      execFileSync("git", ["init", "--quiet"], { cwd });
      writeFileSync(path.join(cwd, ".gitignore"), "ignored.ts\n");
      for (const file of ["tracked.ts", "ignored.ts", "new.ts"]) {
        writeFileSync(path.join(cwd, file), "// TODO: missing boundary");
      }
      execFileSync("git", ["add", "tracked.ts"], { cwd });
      assert.sameMembers(
        checkTodos(cwd).map((task: { file: string }) => task.file),
        ["tracked.ts", "new.ts"],
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
