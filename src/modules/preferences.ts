import { config } from "../../package.json";
import { getPref, setPref } from "../utils/prefs";
import { useL10n } from "../utils/locale";
import { formatStyleUpdatedDate } from "../utils/styleUpdated";
import {
  deleteStylesById,
  getItemMenuStyles,
  onStyleIndexChanged,
  promptImportStyle,
} from "./styles";
import { refreshItemMenu } from "./menu";
import {
  EXTRA_VALUE_COLUMN_KEY_PREF,
  refreshExtraValueColumn,
} from "./extraValueColumn";
import {
  ITEM_MENU_DISABLED,
  ITEM_MENU_STYLE_PREF,
  getItemMenuSourceSelection,
} from "./itemMenu";
import type { StyleFile } from "../../typings/styleIndex";
import { isWindowAlive } from "../utils/window";
import {
  installWPSAddin,
  uninstallWPSAddin,
  installWordTemplate,
  uninstallWordTemplate,
} from "./integration";
import { createLogger } from "../utils/logger";

const log = createLogger("preferences");

type PrefStyleRow = {
  id: string;
  name: string;
  updated: string;
};

/** The preferences pane's module state, non-optional once the pane is open. */
type PrefsData = NonNullable<typeof addon.data.prefs>;

const t = useL10n(["preferences.ftl"]);
const CITATION_DIALOG_INITIAL_COLLECTION_MODE_PREF =
  "citationDialogInitialCollectionMode" as const;
type CitationDialogInitialCollectionMode =
  "mainLibrary" | "followAppSelection" | "lastSelected";

function isCitationDialogInitialCollectionMode(
  value: string,
): value is CitationDialogInitialCollectionMode {
  return ["mainLibrary", "followAppSelection", "lastSelected"].includes(value);
}

function bindCitationDialogInitialCollectionMode(): void {
  const win = addon.data.prefs!.window;
  const radioGroup = win.document.querySelector(
    `#${config.addonRef}-citationDialogInitialCollectionMode`,
  ) as XUL.RadioGroup | null;
  if (!radioGroup) return;

  const current = getPref(CITATION_DIALOG_INITIAL_COLLECTION_MODE_PREF);
  radioGroup.value =
    typeof current === "string" &&
    isCitationDialogInitialCollectionMode(current)
      ? current
      : "mainLibrary";
  radioGroup.addEventListener("command", () => {
    const value = radioGroup.value as CitationDialogInitialCollectionMode;
    setPref(CITATION_DIALOG_INITIAL_COLLECTION_MODE_PREF, value);
  });
}

/** The preferences window while it is open, or null. */
function getPrefsWindow(): Window | null {
  const win = addon.data.prefs?.window;
  // The pane can be closed while the style index keeps changing, and reading a
  // closed window's document throws: every caller here only wants to act while
  // the pane is on screen.
  return win && isWindowAlive(win) ? win : null;
}

/**
 * Fill the item-menu source list: the two fixed options plus one entry per
 * style that declares quick marks or field checks.
 */
function updateItemMenuStyleOptions(): void {
  const win = getPrefsWindow();
  if (!win) return;
  const menulist = win.document.querySelector(
    `#${config.addonRef}-itemMenuStyleId`,
  ) as (XUL.MenuList & { selectedItem?: Element | null }) | null;
  if (!menulist) return;

  const popup = menulist.querySelector("menupopup");
  if (!popup) return;
  while (popup.firstChild) {
    popup.removeChild(popup.firstChild);
  }

  const doc = win.document;
  const append = (label: string, value: string): XUL.MenuItem => {
    const item = doc.createXULElement("menuitem") as XUL.MenuItem;
    item.setAttribute("label", label);
    item.setAttribute("value", value);
    popup.appendChild(item);
    return item;
  };

  const t = useL10n(["preferences.ftl"]);
  const lastUsed = append(t("prefs-item-menu-option-last"), "");
  const disabled = append(
    t("prefs-item-menu-option-disabled"),
    ITEM_MENU_DISABLED,
  );

  const declared = getItemMenuStyles();
  for (const style of declared) {
    append(style.title, style.id);
  }

  // A stored style that is not in the list (deleted, or no longer declaring
  // anything) falls back to "Last used" here; the stored preference is left
  // alone, so a choice survives the moments when the index is empty while
  // styles load.
  const current = String(getPref(ITEM_MENU_STYLE_PREF) ?? "");
  const selected = getItemMenuSourceSelection(
    current,
    declared.map((style) => style.id),
  );
  if (selected === "") {
    menulist.selectedItem = lastUsed;
  } else if (selected === ITEM_MENU_DISABLED) {
    menulist.selectedItem = disabled;
  } else {
    menulist.selectedItem =
      (popup.querySelector(
        `menuitem[value="${CSS.escape(selected)}"]`,
      ) as XUL.MenuItem | null) ?? lastUsed;
  }

  // The list is rebuilt whenever the style index changes, which would otherwise
  // stack one listener per rebuild on the same element.
  if (!menulist.hasAttribute("data-item-menu-bound")) {
    menulist.setAttribute("data-item-menu-bound", "true");
    menulist.addEventListener("command", () => {
      setPref(ITEM_MENU_STYLE_PREF, String(menulist.value ?? ""));
      refreshItemMenu();
    });
  }
}

/**
 * The item-tree column reads one extra key, so the key is edited here and the
 * column is (re)registered on every change: Zotero's own column settings can
 * only toggle columns, not configure what a plugin column shows.
 */
function bindExtraValueColumnKey(): void {
  const win = addon.data.prefs?.window;
  if (!win) return;
  const input = win.document.querySelector(
    `#${config.addonRef}-extraValueColumnKey`,
  ) as HTMLInputElement | null;
  if (!input) return;

  input.value = String(getPref(EXTRA_VALUE_COLUMN_KEY_PREF) ?? "");
  if (input.hasAttribute("data-extra-value-bound")) return;
  input.setAttribute("data-extra-value-bound", "true");

  const commit = () => {
    const value = input.value.trim();
    if (String(getPref(EXTRA_VALUE_COLUMN_KEY_PREF) ?? "") === value) {
      return;
    }
    setPref(EXTRA_VALUE_COLUMN_KEY_PREF, value);
    refreshExtraValueColumn();
  };
  // `change` fires on blur/Enter, so the column is rebuilt once per edit
  // instead of on every keystroke.
  input.addEventListener("change", commit);
}

export function registerPrefs() {
  Zotero.PreferencePanes.register({
    pluginID: addon.data.config.addonID,
    src: rootURI + "content/preferences.xhtml",
    label: t("prefs-title"),
    image: `chrome://${addon.data.config.addonRef}/content/icons/favicon.svg`,
  });
  // The item-menu source list follows the style index while the pane is open
  // (a style imported, saved, deleted elsewhere, or losing its declarations).
  // `updateItemMenuStyleOptions()` returns early when the window is closed.
  onStyleIndexChanged(updateItemMenuStyleOptions);
}

export async function onPrefsWindowLoad(_window: Window) {
  // The pane's DOM and the style table's React root are owned by the
  // preferences window. Drop the module reference when that window closes so
  // the whole pane (and the table's fiber tree) becomes collectable, and so a
  // late style-index change cannot act on a dead window.
  if (addon.data.prefs?.window !== _window) {
    _window.addEventListener(
      "unload",
      () => {
        if (addon.data.prefs?.window === _window) {
          addon.data.prefs = undefined;
        }
      },
      { once: true },
    );
  }

  if (!addon.data.prefs) {
    addon.data.prefs = {
      window: _window,
      columns: [
        {
          dataKey: "name",
          label: t("prefs-table-title") || "Name",
          fixedWidth: false,
          width: 200,
        },
        {
          dataKey: "updated",
          label: t("prefs-table-detail") || "Updated",
          fixedWidth: true,
          width: 160,
        },
      ],
      rows: [],
      tableHelper: null,
    };

    // Fix: table may not display fully when pane is not initially visible.
    // Re‑invalidate when the prefpane becomes visible (matching Zotero's approach).
    const prefPane = _window.frameElement?.closest("prefpane");
    if (prefPane) {
      prefPane.addEventListener("showing", () => {
        addon.data.prefs?.tableHelper?.treeInstance?.invalidate();
      });
    }
  } else {
    // A helper reused across pane loads would be rendered into the previous
    // pane's document, leaving the new pane's container empty. A helper is
    // bound to the window it was constructed with, so a different window means
    // the old one has to go.
    if (addon.data.prefs.window !== _window) {
      addon.data.prefs.tableHelper = null;
    }
    addon.data.prefs.window = _window;
  }
  bindCitationDialogInitialCollectionMode();
  updateItemMenuStyleOptions();
  bindExtraValueColumnKey();
  await updatePrefsUI();
  // Bound once per pane load with plain `onclick` assignments: a later table
  // rebuild must not stack another handler on the static buttons.
  bindStyleButtons();
  bindPrefEvents();
  bindIntegrationButtons();
}

/** The slice of the table's selection the pane reads and restores. */
type PrefTableSelection = {
  isSelected?: (index: number) => boolean;
  toggleSelect?: (index: number) => void;
  clearSelection?: () => void;
};

function getPrefTableSelection(prefs: PrefsData): PrefTableSelection | null {
  return (
    (prefs.tableHelper?.treeInstance as { selection?: PrefTableSelection })
      ?.selection ?? null
  );
}

/** Style ids the user has selected, read before the rows are replaced. */
function readSelectedStyleIds(prefs: PrefsData): string[] {
  const selection = getPrefTableSelection(prefs);
  if (!selection?.isSelected) return [];
  const ids: string[] = [];
  (prefs.rows as PrefStyleRow[]).forEach((row, index) => {
    if (selection.isSelected?.(index)) {
      ids.push(row.id);
    }
  });
  return ids;
}

/**
 * Re-select the rows whose style ids survived a rebuild.
 *
 * A deleted style is simply absent from `rows`, so it drops out of the
 * selection instead of marking whichever row inherited its index.
 */
function applySelectedStyleIds(
  prefs: PrefsData,
  rows: readonly PrefStyleRow[],
  selectedIds: readonly string[],
): void {
  const selection = getPrefTableSelection(prefs);
  if (!selection?.clearSelection) return;
  const retained = new Set(selectedIds);
  selection.clearSelection();
  if (!retained.size || !selection.toggleSelect) return;
  rows.forEach((row, index) => {
    if (retained.has(row.id)) {
      selection.toggleSelect?.(index);
    }
  });
}

/**
 * Rebuild the style table's rows, reusing the table instance when it exists.
 *
 * The toolkit's `render()` creates a React root on the container but never
 * unmounts it; a rebuild that constructs a second helper would leave the
 * previous root, helper and window pinned forever and would replay its
 * handlers once per rebuild. The table callbacks read `addon.data.prefs.rows`
 * live, so an existing table only needs `invalidate()`.
 */
async function updatePrefsUI(): Promise<void> {
  const prefs = addon.data.prefs;
  if (!prefs?.window) return;

  // Selection is tracked by row index, so a rebuild that drops or reorders
  // rows would point it at whichever style now sits at that index. Capture
  // the selected style ids first and re-apply them by id afterwards:
  // `removeSelectedStyles()` reads the selection through the same indices, and
  // a stale one deletes a style the user never picked.
  const selectedIds = readSelectedStyleIds(prefs);

  const rows = Array.from(addon.data.styles.files.values()).map(
    (m: StyleFile) => ({
      id: m.id,
      name: m.title,
      updated: formatStyleUpdatedDate(m.updated),
    }),
  );
  prefs.rows = rows as PrefStyleRow[];

  if (prefs.tableHelper) {
    applySelectedStyleIds(prefs, rows, selectedIds);
    prefs.tableHelper.treeInstance?.invalidate();
    // The style list drives both the table and the item-menu source options.
    updateItemMenuStyleOptions();
    return;
  }

  const tableHelper = new ztoolkit.VirtualizedTable(prefs.window)
    .setContainerId(`${config.addonRef}-table-container`)
    .setProp({
      id: `${config.addonRef}-prefs-table`,
      // `setLocale` mutates Zotero.Intl.strings; set column locales directly.
      columns: prefs.columns,
      showHeader: true,
      multiSelect: true,
      staticColumns: true,
      disableFontSizeScaling: true,
    })
    .setProp("getRowCount", () => addon.data.prefs?.rows.length || 0)
    .setProp("getRowData", (index) => {
      const r = addon.data.prefs?.rows[index];
      return r
        ? { name: r.name, updated: r.updated }
        : { name: "no data", updated: "" };
    })
    // Returning false prevents the table's default key handling.
    .setProp("onKeyDown", (event: KeyboardEvent) => {
      if (event.key == "Delete" || (Zotero.isMac && event.key == "Backspace")) {
        void removeSelectedStyles();
        return false;
      }
      return true;
    })
    // Row text used by type-ahead.
    .setProp(
      "getRowString",
      (index) => addon.data.prefs?.rows[index].name || "",
    );

  // Publish the helper before rendering so a concurrent rebuild reuses it
  // instead of mounting a second root.
  prefs.tableHelper = tableHelper;

  await new Promise<void>((resolve) => {
    // Render the table.
    tableHelper.render(-1, () => {
      // Zotero's own preferences table also invalidates after layout;
      // without the delay the first render can stay partially blank.
      setTimeout(() => {
        tableHelper.treeInstance?.invalidate();
      });
      resolve();
    });
  });

  // The style list drives both the table and the item-menu source options.
  updateItemMenuStyleOptions();
}

function bindPrefEvents() {
  // Port configuration is managed by Zotero, not by the plugin.
}

function bindStyleButtons() {
  const win = getPrefsWindow();
  if (!win) return;
  const importBtn = win.document.querySelector(
    `#${config.addonRef}-style-import`,
  ) as HTMLButtonElement | null;
  const deleteBtn = win.document.querySelector(
    `#${config.addonRef}-style-delete`,
  ) as HTMLButtonElement | null;
  // `onclick =` replaces instead of adding, so a repeated pane load cannot
  // stack handlers; the handlers read the current helper and window instead of
  // closing over the table instance of the load that bound them.
  if (importBtn) {
    importBtn.onclick = async () => {
      const imported = await promptImportStyle();
      if (imported) {
        await addon.api.reloadStyles();
        await updatePrefsUI();
      }
    };
  }
  if (deleteBtn) {
    deleteBtn.onclick = async () => {
      await removeSelectedStyles();
    };
  }
}

function bindIntegrationButtons() {
  const win = getPrefsWindow();
  if (!win) return;
  const promptWindow = win as unknown as mozIDOMWindowProxy;

  // ── WPS Add‑in buttons ────────────────────────────────
  const wpsInstallBtn = win.document.querySelector(
    `#${config.addonRef}-wps-addon-install`,
  ) as HTMLButtonElement | null;
  const wpsUninstallBtn = win.document.querySelector(
    `#${config.addonRef}-wps-addon-uninstall`,
  ) as HTMLButtonElement | null;

  const setWPSButtonsDisabled = (disabled: boolean) => {
    if (wpsInstallBtn) wpsInstallBtn.disabled = disabled;
    if (wpsUninstallBtn) wpsUninstallBtn.disabled = disabled;
  };

  if (wpsInstallBtn) {
    wpsInstallBtn.onclick = async () => {
      const installIdleLabel =
        wpsInstallBtn.textContent || t("prefs-wps-addon-install");
      const uninstallIdleLabel =
        wpsUninstallBtn?.textContent || t("prefs-wps-addon-uninstall");
      setWPSButtonsDisabled(true);
      wpsInstallBtn.textContent = t("prefs-wps-addon-installing");

      try {
        const result = await installWPSAddin();
        if (result.success) {
          Services.prompt.alert(
            promptWindow,
            t("prefs-wps-addon-title"),
            t("prefs-wps-addon-install-success", {
              args: { path: result.targetDir },
            }),
          );
          return;
        }

        Services.prompt.alert(
          promptWindow,
          t("prefs-wps-addon-title"),
          t("prefs-wps-addon-install-failed", {
            args: { message: result.message },
          }),
        );
      } catch (error) {
        log.error("Failed to install WPS add-on", error);
        Services.prompt.alert(
          promptWindow,
          t("prefs-wps-addon-title"),
          t("prefs-wps-addon-install-failed", {
            args: {
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      } finally {
        setWPSButtonsDisabled(false);
        wpsInstallBtn.textContent = installIdleLabel;
        if (wpsUninstallBtn) wpsUninstallBtn.textContent = uninstallIdleLabel;
      }
    };
  }

  if (wpsUninstallBtn) {
    wpsUninstallBtn.onclick = async () => {
      const installIdleLabel =
        wpsInstallBtn?.textContent || t("prefs-wps-addon-install");
      const uninstallIdleLabel =
        wpsUninstallBtn.textContent || t("prefs-wps-addon-uninstall");
      setWPSButtonsDisabled(true);
      wpsUninstallBtn.textContent = t("prefs-wps-addon-uninstalling");

      try {
        const result = await uninstallWPSAddin();
        if (result.success) {
          Services.prompt.alert(
            promptWindow,
            t("prefs-wps-addon-title"),
            t("prefs-wps-addon-uninstall-success"),
          );
          return;
        }

        Services.prompt.alert(
          promptWindow,
          t("prefs-wps-addon-title"),
          t("prefs-wps-addon-uninstall-failed", {
            args: { message: result.message },
          }),
        );
      } catch (error) {
        log.error("Failed to uninstall WPS add-on", error);
        Services.prompt.alert(
          promptWindow,
          t("prefs-wps-addon-title"),
          t("prefs-wps-addon-uninstall-failed", {
            args: {
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      } finally {
        setWPSButtonsDisabled(false);
        wpsUninstallBtn.textContent = uninstallIdleLabel;
        if (wpsInstallBtn) wpsInstallBtn.textContent = installIdleLabel;
      }
    };
  }

  // ── Word template buttons ──────────────────────────
  const wordInstallBtn = win.document.querySelector(
    `#${config.addonRef}-word-addon-install`,
  ) as HTMLButtonElement | null;
  const wordUninstallBtn = win.document.querySelector(
    `#${config.addonRef}-word-addon-uninstall`,
  ) as HTMLButtonElement | null;

  const setWordButtonsDisabled = (disabled: boolean) => {
    if (wordInstallBtn) wordInstallBtn.disabled = disabled;
    if (wordUninstallBtn) wordUninstallBtn.disabled = disabled;
  };

  if (wordInstallBtn) {
    wordInstallBtn.onclick = async () => {
      const installIdleLabel =
        wordInstallBtn.textContent || t("prefs-word-addon-install");
      const uninstallIdleLabel =
        wordUninstallBtn?.textContent || t("prefs-word-addon-uninstall");

      try {
        setWordButtonsDisabled(true);
        wordInstallBtn.textContent = t("prefs-word-addon-installing");

        const result = await installWordTemplate();
        if (result.success) {
          Services.prompt.alert(
            promptWindow,
            t("prefs-word-addon-title"),
            t("prefs-word-addon-install-success", {
              args: { path: result.targetPath },
            }),
          );
          return;
        }

        Services.prompt.alert(
          promptWindow,
          t("prefs-word-addon-title"),
          t("prefs-word-addon-install-failed", {
            args: { message: result.message },
          }),
        );
      } catch (error) {
        log.error("Failed to install Word template", error);
        Services.prompt.alert(
          promptWindow,
          t("prefs-word-addon-title"),
          t("prefs-word-addon-install-failed", {
            args: {
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      } finally {
        setWordButtonsDisabled(false);
        wordInstallBtn.textContent = installIdleLabel;
        if (wordUninstallBtn) wordUninstallBtn.textContent = uninstallIdleLabel;
      }
    };
  }

  if (wordUninstallBtn) {
    wordUninstallBtn.onclick = async () => {
      const installIdleLabel =
        wordInstallBtn?.textContent || t("prefs-word-addon-install");
      const uninstallIdleLabel =
        wordUninstallBtn.textContent || t("prefs-word-addon-uninstall");
      setWordButtonsDisabled(true);
      wordUninstallBtn.textContent = t("prefs-word-addon-uninstalling");

      try {
        const result = await uninstallWordTemplate();
        if (result.success) {
          Services.prompt.alert(
            promptWindow,
            t("prefs-word-addon-title"),
            t("prefs-word-addon-uninstall-success"),
          );
          return;
        }

        Services.prompt.alert(
          promptWindow,
          t("prefs-word-addon-title"),
          t("prefs-word-addon-uninstall-failed", {
            args: { message: result.message },
          }),
        );
      } catch (error) {
        log.error("Failed to uninstall Word template", error);
        Services.prompt.alert(
          promptWindow,
          t("prefs-word-addon-title"),
          t("prefs-word-addon-uninstall-failed", {
            args: {
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      } finally {
        setWordButtonsDisabled(false);
        wordUninstallBtn.textContent = uninstallIdleLabel;
        if (wordInstallBtn) wordInstallBtn.textContent = installIdleLabel;
      }
    };
  }
}

async function removeSelectedStyles() {
  const prefs = addon.data.prefs;
  const tableHelper = prefs?.tableHelper;
  if (!prefs || !tableHelper) {
    return;
  }
  const selection = tableHelper.treeInstance.selection;
  const styleIds: string[] = [];
  (prefs.rows as PrefStyleRow[]).forEach((row, i) => {
    if (selection.isSelected(i)) {
      styleIds.push(row.id);
    }
  });
  if (!styleIds.length) {
    return;
  }
  const removed = await deleteStylesById(styleIds);
  if (removed) {
    await updatePrefsUI();
  }
}
