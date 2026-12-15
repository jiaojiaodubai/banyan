import { config } from "../../package.json";
import { createResourceScope, listen } from "../utils/lifecycle";
import { useL10n } from "../utils/locale";
import { applyZoteroUIProperties } from "../utils/uiProperties";
import {
  builtInClients,
  listTrustedNativeClients,
  setNativeClientAccess,
  TRUSTED_NATIVE_CLIENTS_PREF,
} from "./server/nativeClients";
import {
  listTrustedOrigins,
  revokeTrustedOrigin,
  TRUSTED_ORIGINS_PREF,
} from "./server/trustedOrigins";

type ConnectionRow = {
  label: string;
  remove?: () => void;
};

const t = useL10n(["preferences.ftl"]);

function readConnections(): ConnectionRow[] {
  return [
    ...builtInClients.map((name) => ({
      label: t("prefs-connections-builtin", { args: { name } }),
    })),
    ...listTrustedNativeClients().map((name) => ({
      label: t("prefs-connections-local", { args: { name } }),
      remove: () => setNativeClientAccess(name, false),
    })),
    ...listTrustedOrigins().map((origin) => ({
      label: t("prefs-connections-website", { args: { origin } }),
      remove: () => revokeTrustedOrigin(origin),
    })),
  ];
}

export function createConnectionsTable(win: Window) {
  const containerId = `${config.addonRef}-connections-container`;
  const container = win.document.getElementById(containerId);
  if (!container) return;

  const scope = createResourceScope("external-connections");
  applyZoteroUIProperties(container);
  let rows = readConnections();
  const table = new ztoolkit.VirtualizedTable(win).setContainerId(containerId);
  const columns = [
    { dataKey: "connection", label: t("prefs-connections-source") },
    {
      dataKey: "remove",
      label: Zotero.getString("general.remove"),
      htmlLabel: " ",
      type: "button",
      fixedWidth: true,
      width: 24,
    },
  ];

  function refresh() {
    if (scope.disposed || win.closed) return;
    const next = readConnections();
    // A site's lastSeenAt update must not replace a focused button.
    if (
      next.length === rows.length &&
      next.every((row, i) => row.label === rows[i].label)
    )
      return;
    const selection = table.treeInstance?.selection;
    const index = selection?.focused ?? 0;
    const selected = rows[index]?.label;
    rows = next;
    const retained = rows.findIndex((row) => row.label === selected);
    table.treeInstance?.invalidate();
    selection?.select(
      retained >= 0 ? retained : Math.min(index, rows.length - 1),
    );
  }

  function remove(
    row: ConnectionRow | undefined,
    event?: KeyboardEvent | MouseEvent,
  ) {
    if (!row?.remove || scope.disposed) return;
    row.remove();
    if (event?.type === "keydown") {
      const button = container?.querySelector<HTMLElement>(
        ".row.selected .icon-action:not([disabled])",
      );
      (
        button ?? container?.querySelector<HTMLElement>(".virtualized-table")
      )?.focus();
    }
  }

  // Use the same button column and renderer as Zotero's style manager.
  // Its button cell does not implement a disabled state by itself.
  const { makeRowRenderer }: _ZoteroTypes.VirtualizedTableModule = win.require(
    "components/virtualized-table",
  );
  const renderRow = makeRowRenderer((index) => {
    const row = rows[index];
    return {
      connection: row.label,
      remove: {
        iconKey: "minus-circle",
        isFocusable: Boolean(row.remove),
        onClick: (_index, event) => remove(row, event),
      },
    };
  });
  table.setProp({
    id: `${config.addonRef}-connections-table`,
    label: t("prefs-connections-title"),
    columns,
    showHeader: true,
    multiSelect: false,
    staticColumns: true,
    getRowCount: () => rows.length,
    getRowString: (index) => rows[index]?.label ?? "",
    renderItem: (index, selection, oldElem, cols) => {
      const node = renderRow(index, selection, oldElem, cols);
      const button = node.querySelector(".icon-action");
      if (button) {
        const row = rows[index];
        const label = row.remove
          ? t("prefs-connections-remove", { args: { name: row.label } })
          : t("prefs-connections-fixed");
        button.setAttribute("title", label);
        button.setAttribute("aria-label", label);
        if (!row.remove) {
          button.setAttribute("disabled", "true");
          button.setAttribute("aria-disabled", "true");
        }
      }
      return node;
    },
    onKeyDown: (event) => {
      if (
        event.key !== "Delete" &&
        !(Zotero.isMac && event.key === "Backspace")
      )
        return true;
      event.preventDefault();
      const selection = table.treeInstance.selection;
      if (!event.repeat && selection.isSelected(selection.focused)) {
        remove(rows[selection.focused]);
      }
      return false;
    },
  });
  table.render(0);
  // Like Zotero's library view, remeasure cached row heights on density changes.
  scope.defer(
    listen(container, "UIPropertiesChanged", () => {
      const tree = table.treeInstance;
      if (
        tree &&
        "updateFontSize" in tree &&
        typeof tree.updateFontSize === "function"
      ) {
        tree.updateFontSize();
      }
    }),
  );
  for (const key of [TRUSTED_ORIGINS_PREF, TRUSTED_NATIVE_CLIENTS_PREF]) {
    const observer = Zotero.Prefs.registerObserver(
      `${config.prefsPrefix}.${key}`,
      refresh,
      true,
    );
    scope.defer(() => Zotero.Prefs.unregisterObserver(observer));
  }
  return { refresh, dispose: scope.dispose };
}
