import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

export type ModuleHarnessOptions = {
  /** Exact source-module specifiers and their replacement exports. */
  require?: Record<string, unknown>;
  /** Globals made available to the production module. */
  globals?: Record<string, unknown>;
  /** TypeScript options merged over the harness CommonJS defaults. */
  compilerOptions?: ts.CompilerOptions;
  /** JavaScript appended after transpilation, useful for test-only inspection. */
  appendSource?: string;
};

/**
 * Transpile and execute an actual TypeScript module in an isolated VM context.
 *
 * Imports are deliberately stubbed by their exact source specifier: a missing
 * stub throws immediately instead of silently loading a different module from
 * Node's process. This lets Node tests exercise production entry-point wiring
 * while controlling Gecko/Zotero dependencies.
 */
export function loadTypeScriptModule<
  TExports extends Record<string, unknown> = Record<string, unknown>,
>(
  relativePath: string,
  options: ModuleHarnessOptions = {},
): { exports: TExports; context: vm.Context } {
  const sourcePath = path.resolve(repositoryRoot, relativePath);
  const source = readFileSync(sourcePath, "utf8");
  const transpiled = ts.transpileModule(source, {
    fileName: sourcePath,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      ...options.compilerOptions,
    },
  });
  const errors = (transpiled.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length > 0) {
    const details = errors
      .map((diagnostic) =>
        ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      )
      .join("\n");
    throw new Error(`Could not transpile ${relativePath}:\n${details}`);
  }

  const module = { exports: {} as Record<string, unknown> };
  const stubs = options.require ?? {};
  const requireStub = (specifier: string): unknown => {
    if (Object.prototype.hasOwnProperty.call(stubs, specifier)) {
      return stubs[specifier];
    }
    throw new Error(
      `No require stub for '${specifier}' imported by '${relativePath}'`,
    );
  };
  const context = vm.createContext({
    ...options.globals,
    require: requireStub,
    module,
    exports: module.exports,
    __filename: sourcePath,
    __dirname: path.dirname(sourcePath),
  });
  const script = `${transpiled.outputText}\n${options.appendSource ?? ""}`;
  vm.runInContext(script, context, { filename: sourcePath });

  return { exports: module.exports as TExports, context };
}
