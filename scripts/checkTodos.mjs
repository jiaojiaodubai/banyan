#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx|jsonc)$/i;
const MARKER = /^@?(?:todo|fixme)\b/i;
const PLACEHOLDER = /^(?:tbd|tba|n\/a|none|todo|fixme|later|someday|soon|when possible|待定|以后|以后再说|有空再做|等有空|有空|暂无|待补充|再说|无)[.!。！]*$/i;

// Read the trivia between tokens so a style embedded in a template string
// cannot add a task. Include punctuation and EOF (e.g. an otherwise empty file).
function scriptComments(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const lines = [];
  function visit(node) {
    if (node.kind === ts.SyntaxKind.JSDoc) return;
    if (!ts.isToken(node)) {
      node.getChildren(source).forEach(visit);
      return;
    }
    const pos = node.getFullStart();
    if (node.getStart(source) === pos) return;
    // At offset zero the leading range already includes the first line.
    const ranges = [
      ...(pos === 0 ? [] : ts.getTrailingCommentRanges(text, pos) ?? []),
      ...(ts.getLeadingCommentRanges(text, pos) ?? []),
    ];
    for (const range of ranges) {
      const line = source.getLineAndCharacterOfPosition(range.pos).line;
      const block = range.kind === ts.SyntaxKind.MultiLineCommentTrivia;
      const body = text.slice(range.pos + 2, range.end - (block ? 2 : 0));
      body.split(/\r?\n/).forEach((value, i) => {
        lines.push({ line: line + i + 1, value: value.replace(/^[\s*/]+/, "").trim() });
      });
    }
  }
  visit(source);
  return lines;
}

function textComments(file, text) {
  const lines = [];
  const markdown = /\.md$/i.test(file);
  const hash = /\.(?:ftl|ya?ml|ps1|sh)$/i.test(file) || file.startsWith(".githooks/");
  let fence;
  let closing;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    let value = raw.trim();
    if (markdown && !closing) {
      if (fence) {
        if (value.startsWith(fence) && !value.slice(fence.length).trim()) fence = undefined;
        continue;
      }
      fence = value.match(/^(`{3,}|~{3,})/)?.[0];
      if (fence) continue;
      value = value.replace(/^[-*+]\s+(?:\[ \]\s+)?/, "");
    }
    if (hash) {
      if (!value.startsWith("#")) continue;
      value = value.replace(/^#+\s*/, "");
    } else if (closing || value.includes("<!--") || /\.css$/i.test(file)) {
      if (!closing) {
        const opening = /\.css$/i.test(file) ? "/*" : "<!--";
        if (!value.includes(opening)) continue;
        value = value.slice(value.indexOf(opening) + opening.length);
        closing = opening === "/*" ? "*/" : "-->";
      }
      if (value.includes(closing)) {
        value = value.slice(0, value.indexOf(closing));
        closing = undefined;
      }
      value = value.replace(/^\s*\*?\s*/, "");
    } else if (!markdown) continue;
    lines.push({ line: index + 1, value: value.trim() });
  }
  return lines;
}

function meaningful(value) {
  return /[\p{L}\p{N}]/u.test(value) && !PLACEHOLDER.test(value) && !/^(?:<.*>|#\d+)$/.test(value);
}

export function scanTodos(file, text) {
  if (!/\b(?:todo|fixme)\b/i.test(text)) return [];
  const lines = SCRIPT.test(file) ? scriptComments(file, text) : textComments(file, text);
  const tasks = [];
  for (const [i, { line, value }] of lines.entries()) {
    if (!MARKER.test(value)) continue;
    const field = (offset, pattern) => {
      const next = lines[i + offset];
      return next?.line === line + offset ? next.value.match(pattern)?.[1].trim() ?? "" : "";
    };
    const action = field(0, /^@?(?:todo|fixme)\s*[:：](.*)$/i);
    const when = field(1, /^when\s*[:：](.*)$/i);
    const why = field(2, /^why\s*[:：](.*)$/i);
    const invalid = Object.entries({ action, when, why })
      .filter(([, content]) => !meaningful(content))
      .map(([key]) => key);
    tasks.push({ file, line, action, when, why, invalid });
  }
  return tasks;
}

export function checkTodos(root = ROOT) {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root, encoding: "utf8",
  }).split("\0");
  const tasks = [];
  for (const file of files) {
    if (!SCRIPT.test(file) && !/\.(?:md|css|x?html|ftl|ya?ml|ps1|sh)$/i.test(file) && !file.startsWith(".githooks/")) continue;
    const full = path.join(root, file);
    if (!lstatSync(full, { throwIfNoEntry: false })?.isFile()) continue;
    tasks.push(...scanTodos(file, readFileSync(full, "utf8")));
  }
  return tasks;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tasks = checkTodos();
  for (const { file, line, action, when, why, invalid } of tasks) {
    if (invalid.length) {
      process.stderr.write(
        `${file}:${line} invalid ${invalid.join(", ")}. ` +
        "Use three consecutive lines: TODO: <action> / When: <trigger> / Why: <blocker>\n",
      );
      process.exitCode = 1;
    } else {
      process.stdout.write(`${file}:${line} ${action}\n  When: ${when}\n  Why: ${why}\n`);
    }
  }
  process.stdout.write(`check:todos scanned ${tasks.length} tasks\n`);
}
