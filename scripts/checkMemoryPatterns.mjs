#!/usr/bin/env node
/**
 * Static checks for the two memory patterns behind the 0.6.0-beta findings.
 *
 * Rule (a) `await-unload` (error): an `addEventListener("unload", ...)` call
 * that runs after the first `await` of its enclosing async function. The
 * window can be closed, or init can throw, while that await is pending; the
 * teardown then never gets registered. Register the unload listener before the
 * first await (or at module top level) and guard async continuations.
 *
 * Rule (b) `module-map-no-eviction` (warning): a module-level `const x =
 * new Map()`. String keys cannot use WeakMap and are never collected by GC, so
 * the map needs explicit eviction or a documented lifetime bound. The check is
 * a warning because the right eviction point is per module; confirm it by hand.
 *
 * Whitelist:
 * - `// memory: ok` on the offending line (or inside the call expression)
 *   suppresses the issue on that line.
 * - `/* memory: allow-module-map -- <reason> *\/` near the top of the file
 *   suppresses rule (b) for the whole file; a reason is required. Use it only
 *   for a container whose lifetime is the process/plugin and whose growth is
 *   bounded by the host (for example one state per main window).
 * - `MODULE_MAP_FILE_ALLOWLIST` below carries the same suppression for files
 *   that predate the rule, where the reason lives in the tool instead of next
 *   to the declaration.
 *
 * Runs as `pnpm check:memory`, part of `pnpm lint:check`.
 *
 * Usage:
 *   node scripts/checkMemoryPatterns.mjs              # scan src/
 *   node scripts/checkMemoryPatterns.mjs src test     # scan files/directories
 *   node scripts/checkMemoryPatterns.mjs --check      # same as the default
 *
 * Exit codes: 0 when there is no error (warnings are allowed), 1 when at least
 * one error was found, 2 when no source file matched.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_TARGETS = ["src"];
const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);
const ALWAYS_SKIP_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "build",
  "dist",
  "logs",
]);

const UNLOAD_TYPE = "unload";
const LINE_MARKER = /\bmemory:\s*ok\b/;
// `[\s*]*` tolerates the ` * ` gutter of a multi-line block comment, so the
// directive can be written above the imports and wrapped like any other.
const FILE_ALLOW_MODULE_MAP =
  /\/\*[\s*]*memory:\s*allow-module-map\b([\s\S]*?)\*\//;
const FILE_ALLOW_SCAN_LINES = 20;
const EVICTION_NAME = /max|limit|capacity|evict|lru|ttl/i;

/**
 * By-design module-level maps that predate the rule.
 *
 * Prefer the source-level allow-module-map directive. These entries cover files
 * that were frozen by the fix batch that introduced this check; when such a
 * file is edited for another reason, move the entry into a file-top comment so
 * the reason lives next to the declaration.
 *
 * @type {Map<string, string>}
 */
const MODULE_MAP_FILE_ALLOWLIST = new Map([
  [
    "src/dialogs/createOutputDialog.ts",
    "per-dialog bundle: optionDrafts exists only while this dialog window is open",
  ],
]);

const RULE_AWAIT_UNLOAD = "await-unload";
const RULE_MODULE_MAP = "module-map-no-eviction";
const RULE_DIRECTIVE_NO_REASON = "memory-directive-without-reason";

const DOCS = "docs/RESOURCE_LIFECYCLE.md";

function makeIssue(code, severity, line, column, message) {
  return { code, severity, line, column, message };
}

function isStringLiteralLike(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function propertyNameOf(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (
    ts.isElementAccessExpression(node) &&
    node.argumentExpression &&
    isStringLiteralLike(node.argumentExpression)
  ) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function isFunctionLike(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function hasAsyncModifier(node) {
  const modifiers =
    typeof ts.canHaveModifiers === "function" && ts.canHaveModifiers(node)
      ? ts.getModifiers(node)
      : node.modifiers;
  return Boolean(
    modifiers &&
      modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword),
  );
}

function nearestFunctionLike(node) {
  let current = node.parent;
  while (current) {
    if (isFunctionLike(current)) return current;
    current = current.parent;
  }
  return undefined;
}

function isAwaitPoint(node) {
  return (
    ts.isAwaitExpression(node) ||
    (ts.isForOfStatement(node) && node.awaitModifier !== undefined)
  );
}

/**
 * The first suspension point that can run before a statement of `fn`, looking
 * only at `fn`'s own statements: awaits inside nested functions follow that
 * function's lifetime, so they must not count for the outer one.
 */
function firstOwnAwait(fn) {
  let found;
  const visit = (node) => {
    if (found) return;
    if (isAwaitPoint(node)) {
      found = node;
      return;
    }
    if (isFunctionLike(node)) return;
    ts.forEachChild(node, visit);
  };
  if (fn.body) visit(fn.body);
  return found;
}

function isUnloadAddEventListenerCall(node) {
  if (!ts.isCallExpression(node)) return false;
  if (propertyNameOf(node.expression) !== "addEventListener") return false;
  const [first] = node.arguments;
  return Boolean(
    first && isStringLiteralLike(first) && first.text === UNLOAD_TYPE,
  );
}

function hasLineMarker(lines, startLine, endLine) {
  for (let line = startLine; line <= endLine && line < lines.length; line += 1) {
    if (LINE_MARKER.test(lines[line])) return true;
  }
  return false;
}

function readModuleMapDirective(lines) {
  const head = lines.slice(0, FILE_ALLOW_SCAN_LINES).join("\n");
  const match = head.match(FILE_ALLOW_MODULE_MAP);
  if (!match) {
    return { allowed: false, malformed: false, line: 0 };
  }
  const body = match[1] || "";
  const separator = body.indexOf("--");
  const reason = separator === -1 ? "" : body.slice(separator + 2).trim();
  const line =
    lines.slice(0, FILE_ALLOW_SCAN_LINES).findIndex((text) =>
      FILE_ALLOW_MODULE_MAP.test(text),
    ) + 1;
  return { allowed: reason.length > 0, malformed: reason.length === 0, line };
}

function findAwaitUnloadIssues(sourceFile, lines, issues) {
  const visit = (node) => {
    if (isUnloadAddEventListenerCall(node)) {
      const owner = nearestFunctionLike(node);
      if (owner && hasAsyncModifier(owner)) {
        const firstAwait = firstOwnAwait(owner);
        if (
          firstAwait &&
          firstAwait.getStart(sourceFile) < node.getStart(sourceFile)
        ) {
          const start = sourceFile.getLineAndCharacterOfPosition(
            node.getStart(sourceFile),
          );
          const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
          if (!hasLineMarker(lines, start.line, end.line)) {
            issues.push(
              makeIssue(
                RULE_AWAIT_UNLOAD,
                "error",
                start.line + 1,
                start.character + 1,
                'addEventListener("unload") is registered after the first await of its async function; register it before that await, or guard window.closed / scope.disposed after each await ' +
                  `(${DOCS} §3.1).`,
              ),
            );
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

/**
 * Whether this file bounds `mapName`: it calls `mapName.delete()`/`clear()`,
 * or compares `mapName.size` against a literal or a bound-named identifier.
 *
 * The earlier version accepted any identifier in the file whose name matched
 * `/max|limit|capacity|evict|lru|ttl/`, so an unrelated `Math.max(...)` excused
 * every module-level map in the file. Evidence now has to name the map.
 */
function hasEvictionEvidence(sourceFile, mapName) {
  let found = false;
  const isSizeAccess = (node) =>
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "size" &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === mapName;
  const isBound = (node) =>
    ts.isNumericLiteral(node) ||
    (ts.isIdentifier(node) && EVICTION_NAME.test(node.text));
  const visit = (node) => {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const callee = node.expression;
      if (
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === mapName &&
        (callee.name.text === "delete" || callee.name.text === "clear")
      ) {
        found = true;
        return;
      }
    }
    if (ts.isBinaryExpression(node)) {
      const leftSize = isSizeAccess(node.left);
      const rightSize = isSizeAccess(node.right);
      if (leftSize !== rightSize) {
        const other = leftSize ? node.right : node.left;
        if (isBound(other)) {
          found = true;
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function skipParentheses(node) {
  let current = node;
  while (current && ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** Unwrap the type-only wrappers a `new Map()` can be nested in. */
function skipTypeWrappers(node) {
  let current = skipParentheses(node);
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression?.(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = skipParentheses(current.expression);
  }
  return current;
}

function findModuleMapIssues(sourceFile, lines, issues, directive) {
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    // `let` at module scope is the same long-lived container as `const`.
    const flags = statement.declarationList.flags;
    if ((flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      const initializer = skipTypeWrappers(declaration.initializer);
      if (!initializer || !ts.isNewExpression(initializer)) continue;
      if (
        !ts.isIdentifier(initializer.expression) ||
        initializer.expression.text !== "Map"
      ) {
        continue;
      }
      if (directive.allowed) continue;
      if (MODULE_MAP_FILE_ALLOWLIST.has(sourceFile.fileName)) continue;
      const start = sourceFile.getLineAndCharacterOfPosition(
        statement.getStart(sourceFile),
      );
      const end = sourceFile.getLineAndCharacterOfPosition(statement.getEnd());
      if (hasLineMarker(lines, start.line, end.line)) continue;
      if (hasEvictionEvidence(sourceFile, declaration.name.text)) continue;
      issues.push(
        makeIssue(
          RULE_MODULE_MAP,
          "warning",
          start.line + 1,
          start.character + 1,
          `module-level Map "${declaration.name.text}" has no delete/clear/limit/eviction signal in this file; string keys are not WeakMap-compatible and are not collected by GC, so confirm the eviction point or document the whole-session lifetime (${DOCS} §4.3).`,
        ),
      );
    }
  }
}

/**
 * Analyze one source string.
 *
 * @param {string} code TypeScript/JavaScript source.
 * @param {string} [filename] Name used in issue positions (e.g. `src/a.ts`).
 * @returns {{ file: string, issues: Array<{file: string, code: string, severity: "error" | "warning", line: number, column: number, message: string}> }}
 */
export function analyzeSource(code, filename = "<input>") {
  const source = code.replace(/^\uFEFF/, "");
  const sourceFile = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filename),
  );
  const lines = source.split(/\r?\n/);
  const issues = [];

  findAwaitUnloadIssues(sourceFile, lines, issues);

  const directive = readModuleMapDirective(lines);
  if (directive.malformed) {
    issues.push(
      makeIssue(
        RULE_DIRECTIVE_NO_REASON,
        "warning",
        Math.max(directive.line, 1),
        1,
        "memory: allow-module-map needs a reason: /* memory: allow-module-map -- <reason> */; the directive is ignored until a reason is present.",
      ),
    );
  }
  findModuleMapIssues(sourceFile, lines, issues, directive);

  issues.sort(
    (left, right) =>
      left.line - right.line ||
      left.column - right.column ||
      left.code.localeCompare(right.code),
  );
  return {
    file: filename,
    issues: issues.map((issue) => ({ file: filename, ...issue })),
  };
}

function scriptKindFor(filename) {
  switch (extname(filename).toLowerCase()) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function collectSources(targets) {
  const files = [];
  const visited = new Set();

  const walk = (absolute) => {
    if (visited.has(absolute)) return;
    visited.add(absolute);
    let info;
    try {
      info = statSync(absolute);
    } catch {
      return;
    }
    if (info.isDirectory()) {
      for (const entry of readdirSync(absolute, { withFileTypes: true })) {
        if (entry.isDirectory() && ALWAYS_SKIP_DIRECTORIES.has(entry.name)) {
          continue;
        }
        walk(join(absolute, entry.name));
      }
      return;
    }
    if (info.isFile() && SOURCE_EXTENSIONS.has(extname(absolute).toLowerCase())) {
      files.push(absolute);
    }
  };

  for (const target of targets) {
    walk(resolve(process.cwd(), target));
  }
  return files.sort();
}

function toDisplayPath(absolute) {
  return relative(ROOT, absolute).replace(/\\/g, "/");
}

function formatIssue(issue) {
  return `${issue.file}:${issue.line}:${issue.column}  ${issue.severity}  ${issue.code}  ${issue.message}`;
}

function printUsage() {
  console.log(
    [
      "Usage: node scripts/checkMemoryPatterns.mjs [--check] [files-or-directories...]",
      "",
      "  (no arguments)  scan src/",
      "  --check         same behavior; kept for the future lint:check script",
      "",
      "Rules:",
      "  await-unload            error    unload listener after the first await in an async function",
      "  module-map-no-eviction  warning  top-level const Map without delete/clear/limit signal",
      "",
      "Whitelist: // memory: ok  or  /* memory: allow-module-map -- reason */",
    ].join("\n"),
  );
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    printUsage();
    return 0;
  }
  const targets = argv.filter((argument) => !argument.startsWith("-"));
  const scanTargets = targets.length ? targets : DEFAULT_TARGETS;
  const files = collectSources(scanTargets);
  if (files.length === 0) {
    console.error(
      `check:memory: no source files found in ${scanTargets.join(", ")}`,
    );
    return 2;
  }

  const issues = [];
  for (const absolute of files) {
    const result = analyzeSource(
      readFileSync(absolute, "utf8"),
      toDisplayPath(absolute),
    );
    issues.push(...result.issues);
  }
  issues.sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.line - right.line ||
      left.column - right.column ||
      left.code.localeCompare(right.code),
  );

  for (const issue of issues) {
    console.log(formatIssue(issue));
  }

  const errors = issues.filter((issue) => issue.severity === "error");
  const warnings = issues.filter((issue) => issue.severity === "warning");
  if (issues.length > 0) console.log("");
  console.log(
    `check:memory: ${errors.length} error(s), ${warnings.length} warning(s) in ${files.length} file(s)`,
  );
  if (warnings.length > 0 && errors.length === 0) {
    console.log(
      "Warnings require manual confirmation and do not fail the check.",
    );
  }
  return errors.length > 0 ? 1 : 0;
}

const modulePath = resolve(fileURLToPath(import.meta.url));
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
const invokedDirectly =
  invokedPath !== "" &&
  (process.platform === "win32"
    ? invokedPath.toLowerCase() === modulePath.toLowerCase()
    : invokedPath === modulePath);

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
