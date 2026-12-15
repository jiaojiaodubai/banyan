// The toolkit's getRowData accepts text only. Zotero's own row renderer
// also accepts button cells (components/virtualized-table.jsx).
declare namespace _ZoteroTypes {
  interface VirtualizedTableModule {
    makeRowRenderer(
      getRowData: (index: number) => Record<
        string,
        | string
        | {
            iconKey: string;
            isFocusable: boolean;
            onClick: (index: number, event: MouseEvent | KeyboardEvent) => void;
          }
      >,
    ): (
      ...args: Parameters<
        NonNullable<
          import("zotero-plugin-toolkit").VirtualizedTableHelper["props"]["renderItem"]
        >
      >
    ) => HTMLElement;
  }
}
