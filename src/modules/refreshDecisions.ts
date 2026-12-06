import type { CitationContext } from "@banyan/core/types/style";
import type {
  RefreshContextData,
  RefreshDecisions,
} from "../../typings/server";

/**
 * Front-end decisions persisted in the citation source.
 *
 * The word processor owns these values; the backend only forwards them through
 * refresh so they survive a regeneration and can filter the document-items
 * report. Keep this shape in sync with `RefreshContextData.decisions`.
 */
export type ContextDecisions = RefreshDecisions;

/**
 * Copy `contexts[].decisions` before the core normalizes the contexts. The
 * core is free to drop unknown fields from the generated citation source, so
 * the raw request is the authoritative source for these values.
 */
export function collectContextDecisions(
  contexts: unknown,
): Map<string, ContextDecisions> {
  const result = new Map<string, ContextDecisions>();
  if (!Array.isArray(contexts)) {
    return result;
  }

  for (const context of contexts) {
    if (!context || typeof context !== "object") {
      continue;
    }
    const row = context as { id?: unknown; decisions?: unknown };
    const id = typeof row.id === "string" ? row.id : "";
    const decisions = row.decisions;
    if (!id || !decisions || typeof decisions !== "object") {
      continue;
    }
    const kept: ContextDecisions = {};
    for (const [uri, decision] of Object.entries(decisions)) {
      if (typeof decision === "string" && decision.length > 0) {
        kept[uri] = decision;
      }
    }
    if (Object.keys(kept).length > 0) {
      result.set(id, kept);
    }
  }

  return result;
}

/** Flatten resolved decisions (legacy ignored or document-only). */
export function collectIgnoredUris(
  decisions: Map<string, ContextDecisions>,
): Set<string> {
  const ignored = new Set<string>();
  for (const contextDecisions of decisions.values()) {
    for (const [uri, decision] of Object.entries(contextDecisions)) {
      if (decision === "ignored" || decision === "document-only") {
        ignored.add(uri);
      }
    }
  }
  return ignored;
}

/**
 * Remove the host-private decisions extension before contexts reach core/style.
 * The values are re-attached to the response source after generation instead.
 */
export function stripContextDecisions(contexts: unknown): void {
  if (!Array.isArray(contexts)) {
    return;
  }
  for (const context of contexts) {
    if (context && typeof context === "object") {
      delete (context as { decisions?: unknown }).decisions;
    }
  }
}

/** Re-attach decisions to the generated citations (matched by citation id). */
export function attachContextDecisions(
  citations: ReadonlyArray<{ id?: unknown; source?: unknown }>,
  decisions: Map<string, ContextDecisions>,
): void {
  if (decisions.size === 0) {
    return;
  }
  for (const citation of citations) {
    const id = typeof citation.id === "string" ? citation.id : "";
    const kept = decisions.get(id);
    if (!kept || !citation.source || typeof citation.source !== "object") {
      continue;
    }
    (citation.source as { decisions?: ContextDecisions }).decisions = kept;
  }
}

export type { CitationContext, RefreshContextData };
