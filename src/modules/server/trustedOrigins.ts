import { getPref, setPref } from "../../utils/prefs";

const PAIRABLE_ORIGIN_PATTERN =
  /^https?:\/\/(?:localhost|(?:\[[0-9a-f:.]+\])|[a-z0-9.-]+)(?::\d{1,5})?$/i;

export const TRUSTED_ORIGINS_PREF = "serverTrustedOrigins";

type TrustedOriginEntry = {
  origin: string;
  clientName: string;
  grantedAt: number;
  lastSeenAt: number;
};

export function isPairableOrigin(origin: string): boolean {
  return PAIRABLE_ORIGIN_PATTERN.test(origin);
}

function loadTrustedOrigins(): TrustedOriginEntry[] {
  try {
    const entries: unknown = JSON.parse(getPref(TRUSTED_ORIGINS_PREF));
    if (!Array.isArray(entries)) return [];
    return entries.filter(
      (entry): entry is TrustedOriginEntry =>
        entry !== null &&
        typeof entry === "object" &&
        typeof entry.origin === "string" &&
        isPairableOrigin(entry.origin) &&
        typeof entry.clientName === "string" &&
        Number.isFinite(entry.grantedAt) &&
        Number.isFinite(entry.lastSeenAt),
    );
  } catch {
    // A damaged preference grants nothing. The next pairing can replace it.
    return [];
  }
}

function saveTrustedOrigins(entries: TrustedOriginEntry[]): void {
  setPref(TRUSTED_ORIGINS_PREF, JSON.stringify(entries));
}

export function findTrustedOrigin(
  origin: string,
): TrustedOriginEntry | undefined {
  return loadTrustedOrigins().find((entry) => entry.origin === origin);
}

export function touchTrustedOrigin(origin: string): void {
  const entries = loadTrustedOrigins();
  const entry = entries.find((item) => item.origin === origin);
  if (!entry) {
    return;
  }
  const now = Date.now();
  if (now - entry.lastSeenAt < 60_000) {
    return;
  }
  entry.lastSeenAt = now;
  saveTrustedOrigins(entries);
}

export function addTrustedOrigin(origin: string, clientName: string): void {
  const now = Date.now();
  const entries = loadTrustedOrigins().filter(
    (entry) => entry.origin !== origin,
  );
  entries.push({
    origin,
    clientName,
    grantedAt: now,
    lastSeenAt: now,
  });
  saveTrustedOrigins(entries);
}

export function listTrustedOrigins(): string[] {
  return [...new Set(loadTrustedOrigins().map(({ origin }) => origin))];
}

// Re-read on removal so a stale row cannot drop a more recent grant.
export function revokeTrustedOrigin(origin: string): void {
  saveTrustedOrigins(
    loadTrustedOrigins().filter((entry) => entry.origin !== origin),
  );
}
