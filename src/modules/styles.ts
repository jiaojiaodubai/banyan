import { StyleIdentifier } from "../../typings/server";
import type {
  ParamDeclarations,
  Style,
  StyleOptionParam,
  StyleOptionValues,
} from "@banyan/core/types/style";
import {
  resolveStyleOptionState,
  type StyleOptionState,
} from "@banyan/core/validation/paramValues";
import { useL10n } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import { createStyle } from "./sandbox";
import { toStyleOptionParamInfos } from "./styleList";
import { getStyleMigrationHints, promptStyleMigration } from "./styleMigration";
import presetsManifest from "../../addon/content/styleEditor/presets/presets-manifest.json";
import { createLogger } from "../utils/logger";
import {
  parseStyleUpdatedTime,
  pickStyleDuplicateKeeper,
  planStyleLoad,
  resolveStyleWriteTarget,
  STYLE_FILE_EXTENSION,
  type StyleFileRecord,
  type StyleWriteTarget,
  type StyleWriteTargetIO,
} from "../utils/styleFiles";
import type { StyleFile } from "../../typings/styleIndex";
import { StyleInstanceCache } from "../utils/styleInstanceCache";

/** A style file while the directory is being loaded; `style` drops after indexing. */
type LoadedStyleFile = StyleFileRecord & { style?: Style };

const log = createLogger("styles");

const t = useL10n();

/**
 * Executable style instances owned by this bundle (one per window). The shared
 * style index below holds metadata only; see `StyleInstanceCache` for why
 * instances must not be shared between windows.
 */
const styleInstances = new StyleInstanceCache<Style>();

/**
 * Item-menu declarations are executable (`visible`, `check`). They belong to
 * the main-window bundle, which installs these hooks from `styleIndex.ts`;
 * dialogs only ever produce the serializable summary below.
 */
export type StyleDeclarationSummary = {
  hasFieldPresets: boolean;
  itemFieldValidatorTypes: string[];
};

export type StyleIndexHooks = {
  load(style: Style): StyleDeclarationSummary;
  remove(styleId: string): void;
  clear(): void;
};

let styleIndexHooks: StyleIndexHooks | null = null;

/** Install the main-window executable index (see `src/modules/styleIndex.ts`). */
export function registerStyleIndexHooks(hooks: StyleIndexHooks): void {
  styleIndexHooks = hooks;
}

export async function ensureDataDir(): Promise<string> {
  const dataDir = Zotero.DataDirectory.dir;
  const dirName = "banyan";
  const dirPath = PathUtils.join(dataDir, dirName);
  try {
    await IOUtils.makeDirectory(dirPath, {
      createAncestors: true,
      ignoreExisting: true,
    });
  } catch (e) {
    log.error("Failed to create styles data directory", e);
    throw e;
  }
  return dirPath;
}

export async function getParamDeclarations(
  style: StyleIdentifier,
): Promise<ParamDeclarations> {
  const instant = await getStyle(style, { recordLastUsed: false });
  return {
    style: instant.STYLE_OPTIONS ?? [],
    citation: instant.CITATION_PARAMS ?? [],
    cite: instant.CITE_PARAMS ?? [],
  };
}

/** Reading a style for display only must not change what the item menu uses. */
type ReadStyleOptions = { recordLastUsed?: boolean };

/**
 * Declarations plus stored/effective values for one style.
 *
 * The settings UI and the refresh path both go through the core resolver, so
 * what the dialog shows and what `generate()` reads cannot drift.
 *
 * This is a read: a chooser previewing rows must not rewrite `lastUsedStyleId`
 * (and re-index the item menu) merely because the user browsed a style.
 */
export async function getStyleOptionState(
  style: StyleIdentifier,
  values?: StyleOptionValues,
): Promise<{ params: StyleOptionParam[]; state: StyleOptionState }> {
  const instant = await getStyle(style, { recordLastUsed: false });
  const params = instant.STYLE_OPTIONS ?? [];
  return { params, state: resolveStyleOptionState(params, values) };
}

/**
 * Style id of the last style used to generate output (document refresh,
 * "Create Output"), not counting a read for display or an edit in the style
 * editor.
 */
export const LAST_USED_STYLE_PREF = "lastUsedStyleId" as const;

function recordLastUsedStyle(styleId: string): void {
  try {
    if (getPref(LAST_USED_STYLE_PREF) === styleId) {
      return;
    }
    setPref(LAST_USED_STYLE_PREF, styleId);
    notifyStyleIndexChanged();
  } catch (e) {
    log.error("Failed to record recently used style", e);
  }
}

/**
 * Get style from plugin styles index by id
 *
 * `recordLastUsed` is for the paths that are about to render with the style;
 * a chooser previewing rows must leave the preference alone.
 *
 * @throws Error if:
 *  - Data directory cannot be ensured
 *  - Style with given id not found
 *  - Style file cannot be read
 */
export async function getStyle(
  style: StyleIdentifier,
  { recordLastUsed = true }: ReadStyleOptions = {},
): Promise<Style> {
  const epoch = addon.data.styles.epoch;
  const cached = styleInstances.get(style.id, epoch);
  if (cached) {
    if (recordLastUsed) {
      recordLastUsedStyle(style.id);
    }
    return cached;
  }

  const styleEntry = addon.data.styles.files.get(style.id);
  if (!styleEntry) {
    // No alert here: `getStyle()` is also called inside `/banyan/refresh`, and
    // a modal dialog during that request would freeze the calling word
    // processor. Callers that own a user-facing surface show their own error.
    throw Object.assign(new Error(`Style with id ${style.id} not found`), {
      code: "style-not-found" as const,
    });
  }

  let code;
  const dirPath = await ensureDataDir();
  const fullPath = PathUtils.join(dirPath, styleEntry.filename);
  try {
    code = await IOUtils.readUTF8(fullPath);
  } catch (e) {
    log.error(`Failed to read style file: ${fullPath}`, e);
    throw e;
  }

  const instant = await createStyle(code);
  // The index may have changed while the file was being parsed. Only cache the
  // instance when the epoch it was read under is still current; otherwise the
  // next read has to rebuild it anyway.
  if (addon.data.styles.epoch === epoch) {
    styleInstances.set(style.id, instant, epoch);
  }
  if (recordLastUsed) {
    recordLastUsedStyle(style.id);
  }

  return instant;
}

export async function readStyleFile(path: string): Promise<string> {
  try {
    return await IOUtils.readUTF8(path);
  } catch (e) {
    log.error(`Failed to read style file: ${path}`, e);
    throw e;
  }
}

/** Write style code to a data-directory path the caller has already resolved. */
export async function writeStyleFile(
  fullPath: string,
  code: string,
): Promise<void> {
  await IOUtils.writeUTF8(fullPath, code);
}

const STYLE_PRESETS_DIR = "presets";
const STYLE_PRESET_FILES: readonly string[] = presetsManifest;

function getStyleEditorAssetURL(...segments: string[]): string {
  return `chrome://${addon.data.config.addonRef}/content/styleEditor/${segments.join("/")}`;
}

async function readStylePresetFile(fileName: string): Promise<string> {
  return Zotero.File.getContentsFromURLAsync(
    getStyleEditorAssetURL(STYLE_PRESETS_DIR, fileName),
  );
}

/**
 * Index one style. Announcing the change here keeps every path (startup, import,
 * overwrite, preset install, style-editor save) in sync with the item menu and
 * the preference list.
 */
function indexLoadedStyle(style: Style, filename: string): void {
  const styleId = style.INFO.id;
  // The executable instance for this id is stale now (renamed, re-imported or
  // overwritten); drop it so the next `getStyle()` reads the file again. The
  // epoch bump alone would keep the entry alive forever for a style that is
  // never read again.
  styleInstances.delete(styleId);
  addon.data.styles.epoch += 1;
  const declarations = styleIndexHooks?.load(style) ?? {
    hasFieldPresets: Boolean(style.ITEM_FIELD_PRESETS?.length),
    itemFieldValidatorTypes: Object.keys(style.ITEM_FIELD_VALIDATORS ?? {}),
  };
  const entry: StyleFile = {
    id: styleId,
    title: style.INFO.title,
    citationType: style.INFO.citationType ?? "intext-citation",
    description: style.INFO.description,
    updated: style.INFO.updated,
    filename,
    optionParams: toStyleOptionParamInfos(style.STYLE_OPTIONS),
    hasFieldPresets: declarations.hasFieldPresets,
    itemFieldValidatorTypes: declarations.itemFieldValidatorTypes,
  };
  addon.data.styles.files.set(styleId, entry);
  notifyStyleIndexChanged();
}

type StyleIndexListener = () => void;

const styleIndexListeners = new Set<StyleIndexListener>();

/** Depth of the index updates running; a batch notifies once when it ends. */
let styleIndexBatchDepth = 0;
let styleIndexNotifyPending = false;

/**
 * Register a callback invoked after the style index changes (load/import/
 * install/delete). The item menu rebuilds itself from it.
 */
export function onStyleIndexChanged(listener: StyleIndexListener): void {
  styleIndexListeners.add(listener);
}

/** Run several index updates as one notification (see `styleIndexBatchDepth`). */
export async function withStyleIndexBatch<T>(
  run: () => Promise<T>,
): Promise<T> {
  styleIndexBatchDepth++;
  try {
    return await run();
  } finally {
    styleIndexBatchDepth--;
    if (!styleIndexBatchDepth && styleIndexNotifyPending) {
      styleIndexNotifyPending = false;
      notifyStyleIndexChanged();
    }
  }
}

/** Styles that declare Fill Preset Fields or field checks, sorted by title. */
export function getItemMenuStyles(): { id: string; title: string }[] {
  return Array.from(addon.data.styles.files.values())
    .filter(
      (style) =>
        style.hasFieldPresets || Boolean(style.itemFieldValidatorTypes?.length),
    )
    .map(({ id, title }) => ({ id, title }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Whether a style currently contributes Fill Preset Fields. */
export function hasFieldPresets(styleId: string): boolean {
  return addon.data.styles.files.get(styleId)?.hasFieldPresets === true;
}

/** Whether a style currently contributes field checks. */
export function hasItemFieldValidators(styleId: string): boolean {
  return Boolean(
    addon.data.styles.files.get(styleId)?.itemFieldValidatorTypes?.length,
  );
}

/** Whether a style contributes anything to the item menu. */
export function hasItemMenuDeclarations(styleId: string): boolean {
  return hasFieldPresets(styleId) || hasItemFieldValidators(styleId);
}

function notifyStyleIndexChanged(): void {
  if (styleIndexBatchDepth) {
    styleIndexNotifyPending = true;
    return;
  }
  for (const listener of styleIndexListeners) {
    try {
      listener();
    } catch (e) {
      log.error("Style index listener failed", e);
    }
  }
}

/** Directory operations the write-target resolver needs in the data dir. */
function createStyleWriteTargetIO(): StyleWriteTargetIO {
  return {
    dir: ensureDataDir,
    join: (dir, filename) => PathUtils.join(dir, filename),
    basename: (path) => PathUtils.filename(path),
    children: (dir) => IOUtils.getChildren(dir),
    exists: (path) => IOUtils.exists(path),
    readStyleId: async (path) => {
      try {
        const style = await createStyle(await readStyleFile(path));
        return style.INFO?.id || null;
      } catch {
        // A file that does not parse cannot claim the id.
        return null;
      }
    },
  };
}

/**
 * Where an import or an editor save should write a style with `styleID`.
 *
 * `indexed` / `file` both mean "a file already declares this id", so the
 * caller must confirm before overwriting; a new alias name is only chosen when
 * nothing claims the id (see `resolveStyleWriteTarget`).
 */
export function resolveStyleWriteTargetForId(
  styleID: string,
): Promise<StyleWriteTarget> {
  const indexed = addon.data.styles.files.get(styleID);
  return resolveStyleWriteTarget(
    styleID,
    indexed ? { filename: indexed.filename, title: indexed.title } : undefined,
    createStyleWriteTargetIO(),
  );
}

/** Every readable style file in the data dir that declares `styleID`. */
async function findStyleFilePathsById(styleID: string): Promise<string[]> {
  const io = createStyleWriteTargetIO();
  const dirPath = await io.dir();
  const paths = (await io.children(dirPath))
    .filter((path) => path.endsWith(STYLE_FILE_EXTENSION))
    .toSorted();
  const matches: string[] = [];
  for (const path of paths) {
    if ((await io.readStyleId(path)) === styleID) {
      matches.push(path);
    }
  }
  return matches;
}

/**
 * (Re)build the style index from the data directory.
 *
 * Two files may declare the same `INFO.id` — an import that ran while the index
 * was empty, a copy made outside Banyan, a leftover alias from an older build.
 * Only one can be indexed, and leaving the other on disk means it shadows or
 * resurrects on the next load, so the duplicate is resolved the way Zotero
 * resolves duplicate translator files: keep the newer `INFO.updated`, delete the
 * loser, and log the decision instead of prompting.
 */
export async function loadStyles(reset?: boolean): Promise<void> {
  const dirPath = await ensureDataDir();
  if (reset) {
    addon.data.styles.files.clear();
    addon.data.styles.epoch += 1;
    styleInstances.clear();
    styleIndexHooks?.clear();
    // The index stays empty when the directory has no readable style left, so
    // the menu has to hear about the cleared index before the files are read.
    notifyStyleIndexChanged();
  }
  const paths = (await IOUtils.getChildren(dirPath))
    .filter((path) => path.endsWith(STYLE_FILE_EXTENSION))
    .toSorted();

  // A non-reset load (import, moved file) only re-parses new or renamed files;
  // files that are still indexed keep their metadata without rebuilding a
  // sandbox instance that would be dropped again after batching.
  const indexedByFilename = new Map<string, StyleFileRecord>();
  for (const entry of addon.data.styles.files.values()) {
    indexedByFilename.set(entry.filename, {
      id: entry.id,
      filename: entry.filename,
      path: PathUtils.join(dirPath, entry.filename),
      updated: parseStyleUpdatedTime(entry.updated),
    });
  }
  const plan = planStyleLoad(
    paths.map((path) => PathUtils.filename(path)),
    indexedByFilename,
    Boolean(reset),
  );

  // Only metadata is retained per id. A parsed style is indexed and its
  // executable reference dropped immediately, so at most one sandbox instance
  // is alive at a time no matter how many styles the directory holds.
  const records = new Map<string, LoadedStyleFile>();
  const migrations = new Map<string, string[]>();
  const previousNotices = addon.data.styles.migrationNotices;
  const duplicates: Array<{
    keeper: StyleFileRecord;
    discarded: StyleFileRecord;
  }> = [];

  await withStyleIndexBatch(async () => {
    for (const [index, step] of plan.entries()) {
      const path = paths[index];
      let candidate: LoadedStyleFile;
      if (step.indexed) {
        const hints = previousNotices.get(step.filename);
        if (hints) migrations.set(step.filename, hints);
        candidate = { ...step.indexed };
      } else {
        let style: Style;
        try {
          const code = await readStyleFile(path);
          // Old declarations can be silently ignored or fail during evaluation.
          const hints = await getStyleMigrationHints(code);
          if (hints.length) migrations.set(step.filename, hints);
          style = await createStyle(code);
        } catch (e) {
          log.error(`Failed to load style: ${path}`, e);
          continue;
        }
        const id = style.INFO?.id;
        if (!id) {
          // A one-off style may omit INFO.id, but a file in the data directory
          // needs one so it can be indexed.
          log.error(`Style file is missing INFO.id: ${path}`);
          continue;
        }
        candidate = {
          id,
          filename: PathUtils.filename(path),
          path,
          updated: parseStyleUpdatedTime(style.INFO.updated),
          style,
        };
      }

      const existing = records.get(candidate.id);
      if (!existing) {
        records.set(candidate.id, candidate);
        await indexCandidateIfPresent(candidate);
        continue;
      }

      const keeper = pickStyleDuplicateKeeper(existing, candidate);
      const discarded = keeper === existing ? candidate : existing;
      records.set(candidate.id, keeper);
      duplicates.push({
        keeper: toStyleMetadata(keeper),
        discarded: toStyleMetadata(discarded),
      });
      log.warn(
        `样式 ID“${keeper.id}”重复：保留“${keeper.filename}”（updated: ${keeper.updated}），删除“${discarded.filename}”（updated: ${discarded.updated}）`,
      );
      // The keeper may be the record whose index entry was displaced by an
      // earlier candidate; make sure the index really points at it.
      await indexCandidateIfPresent(keeper, true);
    }
  });

  for (const { discarded } of duplicates) {
    try {
      await IOUtils.remove(discarded.path);
      migrations.delete(discarded.filename);
    } catch (e) {
      log.error(`Failed to remove duplicate style file: ${discarded.path}`, e);
    }
  }

  // Editor saves rebuild the entire index. Only report new or changed
  // declarations, and forget files that were migrated or removed.
  addon.data.styles.migrationNotices = migrations;
  const pending = new Map<string, string[]>();
  for (const [filename, hints] of migrations) {
    if (previousNotices.get(filename)?.join("\n") === hints.join("\n")) {
      continue;
    }
    log.warn(`Legacy style declarations in ${filename}: ${hints.join(", ")}`);
    pending.set(filename, hints);
  }
  promptStyleMigration(pending);
}

/** Index a parsed candidate's style once and release the executable reference. */
async function indexCandidateIfPresent(
  record: LoadedStyleFile,
  forceReindex = false,
): Promise<void> {
  if (!record.style) {
    if (!forceReindex) {
      return;
    }
    // A reused record won a duplicate decision after its index entry had been
    // overwritten; re-read it so the index points at the surviving file.
    if (addon.data.styles.files.get(record.id)?.filename === record.filename) {
      return;
    }
    try {
      const style = await createStyle(await readStyleFile(record.path));
      indexLoadedStyle(style, record.filename);
    } catch (e) {
      log.error(`Failed to reindex surviving style: ${record.path}`, e);
    }
    return;
  }
  indexLoadedStyle(record.style, record.filename);
  record.style = undefined;
}

/** Metadata-only copy of a load record, so the style instance can be released. */
function toStyleMetadata(record: LoadedStyleFile): StyleFileRecord {
  return {
    id: record.id,
    filename: record.filename,
    path: record.path,
    updated: record.updated,
  };
}

export async function installPresetStyles(): Promise<void> {
  const dirPath = await ensureDataDir();

  await withStyleIndexBatch(async () => {
    for (const fileName of STYLE_PRESET_FILES) {
      try {
        const code = await readStylePresetFile(fileName);
        const style = await createStyle(code);
        const styleId = style.INFO?.id;
        if (!styleId) {
          throw new Error(`Preset style ${fileName} missing INFO.id`);
        }

        if (addon.data.styles.files.has(styleId)) {
          continue;
        }

        const destPath = PathUtils.join(dirPath, fileName);
        if (await IOUtils.exists(destPath)) {
          continue;
        }

        await IOUtils.writeUTF8(destPath, code);
        indexLoadedStyle(style, fileName);
      } catch (e) {
        log.error(`Failed to install preset style: ${fileName}`, e);
      }
    }
  });
}

/**
 * Import (load) a style file selected by user
 */
export async function promptImportStyle(): Promise<boolean> {
  try {
    const picker = new ztoolkit.FilePicker(
      t("styles-import-picker-title"),
      "open",
      [[t("styles-import-picker-filter-style"), "*.js"]],
    );
    const picked = await picker.open();
    if (!picked) {
      return false;
    }
    const srcPath = String(picked);
    const code = await readStyleFile(srcPath);
    let style: Style;
    try {
      style = await createStyle(code);
      if (!style.INFO?.id) {
        throw new Error(`Style file ${srcPath} missing INFO.id`);
      }
    } catch (e) {
      // Successful imports are covered by the caller's index reload.
      const hints = await getStyleMigrationHints(code);
      if (hints.length) {
        promptStyleMigration(new Map([[PathUtils.filename(srcPath), hints]]));
      }
      throw e;
    }
    const styleId = style.INFO.id;

    // Overwrite by id. A file that already declares the id is overwritten after
    // a prompt even when it is not in the index; silently writing an alias next
    // to it is how one style ended up with two files.
    const target = await resolveStyleWriteTargetForId(styleId);
    if (target.kind === "indexed") {
      const overwrite = Services.prompt.confirm(
        // @ts-expect-error ignore
        null,
        t("styles-overwrite-title"),
        t("styles-id-overwrite-confirm", {
          args: { aTitle: style.INFO.title, bTitle: target.title ?? styleId },
        }),
      );
      if (!overwrite) {
        return false;
      }
    } else if (target.kind === "file") {
      const overwrite = Services.prompt.confirm(
        // @ts-expect-error ignore
        null,
        t("styles-overwrite-title"),
        t("styles-filename-overwrite-confirm", {
          args: { filename: PathUtils.filename(target.path) },
        }),
      );
      if (!overwrite) {
        return false;
      }
    }

    await writeStyleFile(target.path, code);
    // The reload the caller triggers is a non-reset load, which reuses the
    // metadata of a filename it already indexed without parsing it. An
    // overwritten style would then keep its old title, updated date and
    // executable code until Zotero restarts, so drop the record and the cached
    // instance: the reload now treats the file as new.
    if (addon.data.styles.files.delete(styleId)) {
      styleInstances.delete(styleId);
    }
    // The caller asks the main window to reload the index: indexing executable
    // declarations must not happen in the dialog bundle that ran the import.
    return true;
  } catch (e) {
    log.error("Failed to save style code", e);
    return false;
  }
}

/**
 * Delete styles by ids, remove from plugin styles index, remove from cache and delete files
 */
export async function deleteStylesById(ids: string[]): Promise<boolean> {
  if (!ids.length) {
    return false;
  }
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  const targets = uniqueIds
    .map((id) => ({ id, entry: addon.data.styles.files.get(id) }))
    .filter((target) => target.entry);
  if (!targets.length) {
    return false;
  }
  const firstTitle = targets[0].entry!.title || targets[0].id;
  const ok = Services.prompt.confirm(
    // @ts-expect-error ignore
    null,
    t("styles-delete-title"),
    t("styles-delete-confirm", {
      args: { title: firstTitle, count: targets.length },
    }),
  );
  if (!ok) {
    return false;
  }
  const dirPath = await ensureDataDir();
  let removed = false;
  for (const { id, entry } of targets) {
    // Remove every file that declares the id, not only the indexed one: a
    // leftover duplicate would be indexed on the next load, so the deleted
    // style would come back after a restart.
    const paths = new Set(await findStyleFilePathsById(id));
    const indexedPath = PathUtils.join(dirPath, entry!.filename);
    if (!paths.has(indexedPath) && (await IOUtils.exists(indexedPath))) {
      paths.add(indexedPath);
    }
    for (const path of paths) {
      try {
        await IOUtils.remove(path);
      } catch (e) {
        log.error(`Failed to delete style file: ${path}`, e);
      }
    }
    addon.data.styles.files.delete(id);
    addon.data.styles.migrationNotices.delete(entry!.filename);
    styleIndexHooks?.remove(id);
    styleInstances.delete(id);
    removed = true;
  }
  if (removed) {
    addon.data.styles.epoch += 1;
    notifyStyleIndexChanged();
  }
  return removed;
}

/**
 * Render citation contexts with a style in the calling bundle. External
 * automation (the production smoke observer) calls this instead of reaching
 * into the plugin's private style cache.
 */
export async function generateStyle(
  style: StyleIdentifier,
  contexts: Parameters<Style["generate"]>[0],
) {
  const instant = await getStyle(style);
  return instant.generate(contexts);
}
