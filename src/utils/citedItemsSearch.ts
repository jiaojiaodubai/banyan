import type {
  CitationContext,
  IntextCitation,
  NoteCitation,
} from "@banyan/core/types/style";
import { decodeZoteroItemId } from "./itemHandle";

export type DocumentCitationPreview = {
  /** One entry per citation, in document order, without repeats of the previous one. */
  htmlParts: string[];
  /** Plain text of those citations, in the same order. */
  textParts: string[];
};

type CitationOutput = IntextCitation | NoteCitation;

/** Most documents whose citation previews stay resident in one window at once. */
export const CITED_ITEMS_SEARCH_MAX_ENTRIES = 24;

/**
 * Placeholder ids the Word/WPS integrations send when the active document has
 * no usable identity (no saved path and no name). They are not document paths,
 * so no collection-tree row belongs to them and their previews must not be
 * retained or rendered.
 */
export const PLACEHOLDER_DOCUMENT_IDS: readonly string[] = [
  "__no_document__",
  "__unnamed__",
];

/** Whether an integration sent a placeholder instead of a real document id. */
export function isPlaceholderDocumentId(documentId: string): boolean {
  return PLACEHOLDER_DOCUMENT_IDS.includes(documentId.trim());
}

export function getCitedItemsSearchLabel(documentId: string): string {
  const trimmed = documentId.trim();
  if (!trimmed) {
    return "Untitled";
  }

  if (!isFullPathDocumentId(trimmed)) {
    return trimmed;
  }

  const segments = trimmed.split(/[\\/]+/).filter(Boolean);
  const fileName = segments.at(-1) ?? trimmed;
  const withoutExtension = fileName.replace(/\.[^./\\]+$/, "").trim();
  return withoutExtension || fileName || trimmed;
}

export function isFullPathDocumentId(documentId: string): boolean {
  return (
    /^[a-z]:[\\/]/i.test(documentId) ||
    /^\\\\[^\\/]+[\\/][^\\/]+/.test(documentId) ||
    /^\//.test(documentId)
  );
}

export function buildDocumentCitationPreviewMap(
  contexts: CitationContext[],
  citations: CitationOutput[],
  renderToHtml: (citation: CitationOutput) => string,
): Map<number, DocumentCitationPreview> {
  const previewParts = new Map<number, { html: string[]; text: string[] }>();
  const count = Math.min(contexts.length, citations.length);

  for (let index = 0; index < count; index += 1) {
    const context = contexts[index];
    const citation = citations[index];
    const html = renderToHtml(citation).trim();
    const text = citation.content.text.trim();
    if (!html && !text) {
      continue;
    }

    const itemIDs = new Set(
      context.cites
        .map((cite) => decodeZoteroItemId(cite.item.id))
        .filter((itemId): itemId is number => itemId !== undefined),
    );

    for (const itemId of itemIDs) {
      let bucket = previewParts.get(itemId);
      if (!bucket) {
        bucket = { html: [], text: [] };
        previewParts.set(itemId, bucket);
      }

      pushUniquePart(bucket.html, html);
      pushUniquePart(bucket.text, text);
    }
  }

  return new Map(
    Array.from(previewParts.entries()).map(([itemId, parts]) => [
      itemId,
      {
        htmlParts: parts.html,
        textParts: parts.text,
      },
    ]),
  );
}

/** The preview joined the way a cell or a tooltip shows it. */
export function getCitationPreviewText(
  preview: DocumentCitationPreview,
): string {
  return preview.textParts.join("  ");
}

/**
 * Combine what several documents say about one item, in order and without an
 * adjacent repeat.
 */
export function mergeDocumentCitationPreviews(
  previews: DocumentCitationPreview[],
): DocumentCitationPreview {
  const htmlParts: string[] = [];
  const textParts: string[] = [];

  for (const preview of previews) {
    for (const html of preview.htmlParts) {
      pushUniquePart(htmlParts, html);
    }
    for (const text of preview.textParts) {
      pushUniquePart(textParts, text);
    }
  }

  return { htmlParts, textParts };
}

function pushUniquePart(parts: string[], part: string): void {
  if (part && parts.at(-1) !== part) {
    parts.push(part);
  }
}
