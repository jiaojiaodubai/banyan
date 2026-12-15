import {
  manageWord,
  manageWps,
  UnmanagedIntegration,
  type SyncOutcome,
} from "./integration";
import {
  loadIntegrationManifest,
  type IntegrationManifest,
} from "./integrationFiles";
import { createLogger } from "../utils/logger";

const log = createLogger("integration-sync");

export type IntegrationSyncSummary = { word: SyncOutcome; wps: SyncOutcome };

/** A failed or customized installation must not block the other front end. */
async function sync(
  label: string,
  manage: typeof manageWord,
  manifest: IntegrationManifest,
): Promise<SyncOutcome> {
  try {
    return (await manage("sync", manifest)).status;
  } catch (error) {
    if (error instanceof UnmanagedIntegration) {
      log.warn(`${label} integration left unchanged`, error);
      return "protected";
    }
    log.error(`${label} integration sync failed`, error);
    return "failed";
  }
}

export async function syncInstalledIntegrations(): Promise<IntegrationSyncSummary | null> {
  const manifest = await loadIntegrationManifest();
  if (!manifest) return null;
  const [word, wps] = await Promise.all([
    sync("Word", manageWord, manifest),
    sync("WPS", manageWps, manifest),
  ]);
  log.info(
    `Front-end sync: word=${word} wps=${wps} (bundle ${manifest.pluginVersion})`,
  );
  return { word, wps };
}
