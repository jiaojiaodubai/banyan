import type {
  CitationContext,
  CitationSource,
  BibliographyLine,
  IntextCitation,
  NoteCitation,
  StyleInfo,
  StyleOptionValues,
} from "./style";
import type { ParamInfo, StyleSummary } from "./styleIndex";

/**
 * Route-to-payload mapping used by the local HTTP server.
 * Keep in sync with src/modules/server/index.ts.
 * Must declare route's request and response types before implementing server logic.
 */
export type RouteTable = {
  hello: { req: never; res: HelloResponse };
  showInLibrary: {
    req: ShowInLibraryRequestData;
    res: ShowInLibraryResponseData;
  };
  style: { req: StyleRequestData; res: StyleResponseData };
  "style/list": { req: StyleListRequestData; res: StyleListResponseData };
  citation: { req: CitationRequestData; res: CitationResponseData };
  bibliography: {
    req: BibliographyRequestData;
    res: BibliographyResponseData;
  };
  refresh: {
    req: RefreshRequestData;
    res: RefreshResponseData;
  };
  convert: {
    req: ConvertRequestData;
    res: ConvertResponseData;
  };
  progress: {
    req: ProgressRequestData;
    res: ProgressResponseData;
  };
  "document-items": {
    req: DocumentItemsRequestData;
    res: DocumentItemsResponseData;
  };
  "document-items/import": {
    req: DocumentItemsImportRequestData;
    res: DocumentItemsImportResponseData;
  };
  "document-items/repair": {
    req: DocumentItemsRepairRequestData;
    res: DocumentItemsRepairResponseData;
  };
};

/**
 * Front-end decisions persisted in a citation source. `ignored` means the
 * item should not be reported as inaccessible again for this document.
 */
export type RefreshDecisions = Record<string, string>;

/** Citation context plus the front-end-owned decisions extension. */
export type RefreshContextData = CitationContext & {
  decisions?: RefreshDecisions;
};

export type HttpPath = keyof RouteTable;
export type HelloResponse = string;

export type ShowInLibraryRequestData = {
  uri: string;
};

export type ShowInLibraryResponseData = {
  uri: string;
  shown: boolean;
};

/* style dialog */
export type StyleIdentifier = Pick<StyleInfo, "id" | "title">;

/** Style plus the persisted document-wide option values. */
export type StyleBinding = StyleIdentifier & {
  options?: StyleOptionValues;
};

export type StyleRequestData = {
  documentId: string;
  /** Current style binding; absent when the document has no style yet. */
  id?: string;
  title?: string;
  /** Current style's stored values, echoed in the dialog. */
  options?: StyleOptionValues;
  /** Stored values per style, used when switching styles inside the dialog. */
  optionsByStyle?: Record<string, StyleOptionValues>;
};

export type StyleResponseData =
  | (StyleSummary & {
      /** Stored values of the confirmed style (not the effective ones). */
      options: StyleOptionValues;
    })
  | null;

export type StyleListRequestData = Record<string, never>;
export type StyleListEntry = StyleSummary & {
  /**
   * Declared style options for automation. These are the
   * declarations (labels, descriptions, kinds, defaults, states, presets and
   * lists), not a resolved value map.
   */
  optionParams: ParamInfo[];
};
export type StyleListResponseData = StyleListEntry[];

/* Citation dialog */
export type CitationRequestData = {
  documentId: string;
  /** Style binding: options travel with the style for render requests. */
  style: StyleBinding;
  source?: CitationSource;
  /**
   * Stored document-wide option values. Control predicates read the effective
   * values resolved from these, exactly like the style does during generate.
   */
  options?: StyleOptionValues;
};
export type CitationDialogRequestData = Omit<CitationRequestData, "style"> & {
  style: StyleBinding | import("./style").ParamDeclarations;
};
export type CitationResponseData = CitationSource | null;

/* Bibliography dialog */
export type BibliographyLineAndSource = {
  line: BibliographyLine;
  extraSource?: CitationSource;
};
export type BibliographyRequestData = BibliographyLineAndSource & {
  documentId: string;
  style: StyleIdentifier;
};
export type BibliographyResponseData = BibliographyLineAndSource | null;

/* Refresh */
/**
 * Read-only document item inspection (`POST /banyan/document-items`).
 *
 * The front-end sends the same citation contexts it would send to refresh;
 * the backend only scans item identities and reports inaccessible items. It
 * does not take a document/style lock and never runs a style script.
 */
export type DocumentItemsRequestData = {
  documentId: string;
  contexts: RefreshContextData[];
  /** Include entries already marked ignored so the UI can unignore them. */
  includeIgnored?: boolean;
};

/** One distinct inaccessible item found in a document. */
export type DocumentItemInfo = {
  uri: string;
  reason: "deleted" | "cross-library" | "unknown-group" | "invalid-uri";
  /** Cached title for display, when the context has one. */
  title?: string;
  /** Cached item type for display, when the context has one. */
  itemType?: string;
  /** True when the document carries a decision marking this URI ignored. */
  ignored?: boolean;
};

export type DocumentItemsResponseData = {
  items: DocumentItemInfo[];
};

/**
 * Import cross-library items into the current library
 * (`POST /banyan/document-items/import`).
 *
 * Only items whose `reason` is `cross-library` are imported. The response maps
 * each old URI to the newly created item so the front-end can rewrite field
 * data before refreshing.
 */
export type DocumentItemsImportRequestData = {
  documentId: string;
  contexts: RefreshContextData[];
  /**
   * URIs to import. Omit the field to import every cross-library item; an
   * explicit empty array imports nothing.
   */
  uris?: string[];
};

export type ImportedDocumentItem = {
  oldUri: string;
  newUri: string;
  itemId: number;
  key: string;
  libraryID: number;
};

export type DocumentItemsImportFailure = {
  uri: string;
  message: string;
};

export type DocumentItemsImportResponseData = {
  imported: ImportedDocumentItem[];
  failed: DocumentItemsImportFailure[];
};

/** Actions returned by the plugin-owned document-items dialog (mode B). */
export type DocumentItemsRepairAction =
  | { kind: "import"; uris: string[] }
  | { kind: "ignore"; uri: string }
  | { kind: "unignore"; uri: string };

export type DocumentItemsRepairRequestData = {
  documentId: string;
  contexts: RefreshContextData[];
};

export type DocumentItemsRepairResponseData = {
  actions: DocumentItemsRepairAction[];
};

export type RefreshRequestData = {
  documentId: string;
  style: StyleBinding;
  contexts: RefreshContextData[];
  /**
   * Re-resolve the contexts against the live library before the sandbox runs.
   * When enabled (the default), `citations[].source.cites[].item` in the
   * response carries the refreshed identity (`id` and the Zotero-private
   * `z:uri` extension) — merged duplicates resolve to the item that
   * replaced them — and the front-end persists it into the document so that
   * the stale identity is dropped.
   */
  syncItems: boolean;
};
/**
 * A non-fatal problem found while refreshing.
 *
 * Warnings never change the HTTP status and never require user input: the
 * refresh still returns a complete `citations` + `bibliography` payload, and the
 * front-end can decide how/when to surface the affected items (for example in a
 * document-items review UI). `reason` mirrors `InaccessibleReason` in
 * `src/utils/uri.ts`; it is repeated here so this contract file stays standalone.
 *
 * Old front-ends that do not know this field simply ignore it.
 */
export type RefreshWarning = {
  code: "inaccessible-item";
  /** Banyan citation context id whose cite could not be resolved. */
  contextId: string;
  /** Zotero item URI that could not be accessed. Scan skips URI-less cites. */
  uri: string;
  reason: "deleted" | "cross-library" | "unknown-group" | "invalid-uri";
};

export type RefreshResponseData = {
  // 与 sandbox 组装后的完整 citation 输出一致（包含 source）
  citations: IntextCitation[] | NoteCitation[];
  bibliography: BibliographyLine[];
  /**
   * Non-blocking refresh warnings. The payload is always complete; warnings
   * only annotate items the front-end should offer to repair/import later.
   */
  warnings?: RefreshWarning[];
};

/* Convert */
export type ConvertFieldInput = {
  fieldId: string;
  fieldCode: string;
};

export type ConvertRequestData = {
  documentId: string;
  citationType: "intext-citation" | "note-citation";
  fields: ConvertFieldInput[];
};

export type ConvertResponseData =
  | {
      [fieldId: string]: IntextCitation;
    }
  | {
      [fieldId: string]: NoteCitation;
    };

export type ProgressAction = "open" | "close";
export type ProgressRequestData = {
  action: ProgressAction;
  reason?: string;
};
export type ProgressResponseData = {
  action: ProgressAction;
  opened?: boolean;
  closed?: boolean;
};

export type ErrorCode =
  | "cancelled"
  | "dialog_open_failed"
  | "method_not_allowed"
  | "unsupported_media_type"
  | "invalid_params"
  | "style_not_found"
  | `http_${number}`
  | "internal_error";

type SuccessResponse<P extends HttpPath = HttpPath> = {
  ok: true;
  data: RouteTable[P]["res"];
};

type ErrorResponse = {
  ok: false;
  error: { code: ErrorCode; message: string };
};

export type ResponsePayload<P extends HttpPath = HttpPath> =
  SuccessResponse<P> | ErrorResponse;
