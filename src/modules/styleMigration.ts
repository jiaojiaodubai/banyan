import type { Expression } from "acorn";
import { useL10n } from "../utils/locale";
import { createLogger } from "../utils/logger";
import { getTopWindow } from "../utils/window";

// Keep this detection and prompt until the 1.0 release. Only cover names
// shipped in stable releases (v0.1.0–v0.5.0: UI and the style object fallback).
// TODO: Update the migration mappings and the branch tutorial link.
// When: The next breaking style API change lands.
// Why: Draft names can still change and have no released users to migrate.
const STYLE_TUTORIAL =
  "https://github.com/jiaojiaodubai/banyan/blob/0.6.0-beta/docs/Style%20Develop%20Tutorial.MD";
const MAX_DISPLAYED_FILES = 5;
const log = createLogger("styleMigration");
const t = useL10n();

function literalProperties(value?: Expression | null) {
  const fields = new Map<string, Expression>();
  if (value?.type !== "ObjectExpression") return fields;
  for (const prop of value.properties) {
    if (prop.type !== "Property") continue;
    if (!prop.computed && prop.key.type === "Identifier") {
      fields.set(prop.key.name, prop.value);
    } else if (
      prop.key.type === "Literal" &&
      typeof prop.key.value === "string"
    ) {
      fields.set(prop.key.value, prop.value);
    }
  }
  return fields;
}

/** Inspect only declarations. Never run the script or change what the core sees. */
export async function getStyleMigrationHints(code: string): Promise<string[]> {
  // Most files use the current contract. Avoid a second parse on that path.
  if (!/\b(?:UI|style)\b/.test(code)) return [];

  let program;
  try {
    // Keep the parser out of dialog bundles that only read the style index.
    const { parse } = await import("acorn");
    program = parse(code, {
      ecmaVersion: "latest",
      allowReturnOutsideFunction: true,
    });
  } catch {
    // Syntax errors and unsupported syntax belong to the normal loader.
    return [];
  }

  const globals = new Map<string, Expression | null | undefined>();
  for (const node of program.body) {
    if (node.type === "FunctionDeclaration" && node.id?.name === "generate") {
      globals.set("generate", undefined);
    }
    if (node.type !== "VariableDeclaration") continue;
    for (const { id, init } of node.declarations) {
      if (id.type === "Identifier") globals.set(id.name, init);
    }
  }

  // v0.5.0 also looked up missing exports on a top-level style object.
  const wrapped = literalProperties(globals.get("style"));
  const hints: string[] = [];
  if (globals.has("UI") || wrapped.has("UI")) {
    const source = globals.has("UI") ? "UI" : "style.UI";
    const scopes = literalProperties(globals.get("UI") ?? wrapped.get("UI"));
    // For a factory call we can only identify the binding, so show both scopes.
    if (!scopes.size || scopes.has("citation")) {
      hints.push(`${source}.citation → CITATION_PARAMS`);
    }
    if (!scopes.size || scopes.has("cite")) {
      hints.push(`${source}.cite → CITE_PARAMS`);
    }
  }
  for (const name of [
    "INFO",
    "generate",
    "ITEM_FIELD_PRESETS",
    "ITEM_FIELD_VALIDATORS",
  ]) {
    if (wrapped.has(name) && !globals.has(name)) {
      hints.push(`style.${name} → ${name}`);
    }
  }
  return hints;
}

/** One native prompt per batch, outside sandbox evaluation and HTTP refresh. */
export function promptStyleMigration(
  files: ReadonlyMap<string, string[]>,
): void {
  if (!files.size) return;
  try {
    const names = [...files.keys()];
    const displayed = names.slice(0, MAX_DISPLAYED_FILES);
    if (names.length > displayed.length) {
      displayed.push(
        t("styles-migration-more", {
          args: { count: names.length - displayed.length },
        }),
      );
    }
    const changes = new Set([...files.values()].flat());
    const message = t("styles-migration-message", {
      args: { files: displayed.join("\n"), changes: [...changes].join("\n") },
    });
    const choice = Zotero.Prompt.confirm({
      window: getTopWindow(),
      title: t("styles-migration-title"),
      text: message,
      button0: t("styles-migration-open"),
      button1: t("styles-migration-later"),
      defaultButton: 1,
    });
    if (choice === 0) Zotero.launchURL(STYLE_TUTORIAL);
  } catch (e) {
    log.error("Failed to show style migration guidance", e);
  }
}
