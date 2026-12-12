/**
 * Keep installed word-processor front-ends in step with the bundled ones.
 *
 * Banyan ships the Word template and the WPS add-in inside the plugin XPI. A
 * user who installs the front-ends through the preferences pane explicitly
 * opts into having them on disk; after a plugin upgrade those copies otherwise
 * stay at the version that was current when they were installed. That is how a
 * broken template survived a beta release: the plugin was updated, the
 * installed `.dotm` was not.
 *
 * Startup therefore compares the *bytes* of an already-installed front-end
 * with the bundled artifact recorded in `integration-manifest.json` and
 * re-installs it when they differ. Comparing bytes (not a recorded version
 * number) also repairs installs made by an older plugin whose bundle shared
 * the current version number.
 *
 * Absent front-ends are never installed automatically: installing is still an
 * explicit user action in the preferences pane.
 */
import {
  getInstalledWPSAddinDirectories,
  getWordStartupDir,
  installWPSAddin,
  installWordTemplate,
  WORD_TEMPLATE_FILE_NAME,
} from "./integration";
import { createLogger } from "../utils/logger";

const log = createLogger("integration-sync");

/** Resource path inside the add-on of the build-generated artifact manifest. */
export const INTEGRATION_MANIFEST_RESOURCE_PATH =
  "integration/integration-manifest.json";

type FileDigest = {
  sha256: string;
  size: number;
};

export type IntegrationManifest = {
  schemaVersion: 1;
  pluginVersion: string;
  word: FileDigest & { path: string };
  wps: {
    name: string;
    version: string;
    dir: string;
    files: Record<string, FileDigest>;
  };
};

export type SyncOutcome = "skipped-absent" | "current" | "updated" | "failed";

export type InstallResult = {
  success: boolean;
  message?: string;
};

/**
 * Host operations the sync needs. Tests inject a fake; production uses the
 * Zotero/IOUtils implementation at the bottom of this file.
 */
export type IntegrationSyncIO = {
  getWordTemplatePath: () => Promise<string>;
  /** File size, or null when the path does not exist. */
  statSize: (path: string) => Promise<number | null>;
  readBytes: (path: string) => Promise<Uint8Array>;
  hashBytes: (bytes: Uint8Array) => Promise<string>;
  /** Absolute directories of WPS add-ins installed under the jsaddons dir. */
  listInstalledWpsDirs: () => Promise<string[]>;
  joinPath: (...segments: string[]) => string;
  installWord: () => Promise<InstallResult>;
  installWps: () => Promise<InstallResult>;
};

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function isFileDigest(value: unknown): value is FileDigest {
  if (!value || typeof value !== "object") return false;
  const digest = value as Record<string, unknown>;
  return (
    typeof digest.sha256 === "string" &&
    SHA256_PATTERN.test(digest.sha256) &&
    typeof digest.size === "number" &&
    Number.isSafeInteger(digest.size) &&
    digest.size >= 0
  );
}

/**
 * Validate the build-generated manifest. Returns null when the shape is not
 * one this plugin understands (for example a workspace without an assembled
 * integration bundle).
 */
export function parseIntegrationManifest(
  raw: unknown,
): IntegrationManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const manifest = raw as Record<string, unknown>;
  if (manifest.schemaVersion !== 1) return null;
  if (typeof manifest.pluginVersion !== "string") return null;

  const word = manifest.word as Record<string, unknown> | undefined;
  if (!word || typeof word.path !== "string") {
    return null;
  }
  const wordPath = word.path;
  if (!isFileDigest(word)) {
    return null;
  }

  const wps = manifest.wps as Record<string, unknown> | undefined;
  if (
    !wps ||
    typeof wps.name !== "string" ||
    typeof wps.version !== "string" ||
    typeof wps.dir !== "string" ||
    !wps.files ||
    typeof wps.files !== "object"
  ) {
    return null;
  }
  const files: Record<string, FileDigest> = {};
  for (const [relativePath, digest] of Object.entries(
    wps.files as Record<string, unknown>,
  )) {
    if (!relativePath || relativePath.includes("..")) return null;
    if (!isFileDigest(digest)) return null;
    files[relativePath] = { sha256: digest.sha256, size: digest.size };
  }
  if (!Object.keys(files).length) return null;

  return {
    schemaVersion: 1,
    pluginVersion: manifest.pluginVersion,
    word: {
      path: wordPath,
      sha256: word.sha256,
      size: word.size,
    },
    wps: {
      name: wps.name,
      version: wps.version,
      dir: wps.dir,
      files,
    },
  };
}

async function fileMatches(
  io: IntegrationSyncIO,
  path: string,
  expected: FileDigest,
): Promise<boolean> {
  const size = await io.statSize(path);
  if (size !== expected.size) return false;
  const hash = await io.hashBytes(await io.readBytes(path));
  return hash === expected.sha256;
}

/** Update the installed Word template when its bytes no longer match. */
export async function syncWordTemplate(
  manifest: IntegrationManifest,
  io: IntegrationSyncIO,
): Promise<SyncOutcome> {
  let templatePath: string;
  try {
    templatePath = await io.getWordTemplatePath();
  } catch {
    // The Word startup folder does not exist on hosts without Word (for
    // example the Linux CI runner); there is nothing to keep in sync there.
    return "skipped-absent";
  }
  if ((await io.statSize(templatePath)) === null) {
    return "skipped-absent";
  }
  if (await fileMatches(io, templatePath, manifest.word)) {
    return "current";
  }

  log.info(`Updating installed Word template at ${templatePath}`);
  const result = await io.installWord();
  if (!result.success) {
    log.error(
      `Failed to update the installed Word template: ${result.message ?? "unknown error"}`,
    );
    return "failed";
  }
  return "updated";
}

async function installedWpsMatches(
  manifest: IntegrationManifest,
  io: IntegrationSyncIO,
  installedDir: string,
): Promise<boolean> {
  for (const [relativePath, expected] of Object.entries(manifest.wps.files)) {
    const path = io.joinPath(installedDir, ...relativePath.split("/"));
    if (!(await fileMatches(io, path, expected))) {
      return false;
    }
  }
  return true;
}

/** Update an installed WPS add-in when its bundle no longer matches. */
export async function syncWpsAddin(
  manifest: IntegrationManifest,
  io: IntegrationSyncIO,
): Promise<SyncOutcome> {
  const installedDirs = await io.listInstalledWpsDirs();
  if (!installedDirs.length) {
    return "skipped-absent";
  }

  for (const installedDir of installedDirs) {
    if (await installedWpsMatches(manifest, io, installedDir)) {
      return "current";
    }
  }

  log.info(
    `Updating installed WPS add-in to ${manifest.wps.version} (${installedDirs.join(", ")})`,
  );
  const result = await io.installWps();
  if (!result.success) {
    log.error(
      `Failed to update the installed WPS add-in: ${result.message ?? "unknown error"}`,
    );
    return "failed";
  }
  return "updated";
}

export type IntegrationSyncSummary = {
  word: SyncOutcome;
  wps: SyncOutcome;
};

/**
 * Sync both front-ends. One front-end failing must not stop the other, so the
 * two are awaited independently and failures are folded into the result.
 */
export async function applyIntegrationManifest(
  manifest: IntegrationManifest,
  io: IntegrationSyncIO,
): Promise<IntegrationSyncSummary> {
  const [word, wps] = await Promise.all([
    syncWordTemplate(manifest, io).catch((error: unknown) => {
      log.error("Word template sync failed", error);
      return "failed" as SyncOutcome;
    }),
    syncWpsAddin(manifest, io).catch((error: unknown) => {
      log.error("WPS add-in sync failed", error);
      return "failed" as SyncOutcome;
    }),
  ]);
  return { word, wps };
}

// ── Production IO ────────────────────────────────────────────

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = bytes.buffer as ArrayBuffer;
  const view = new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", view);
  return toHex(new Uint8Array(digest));
}

function createProductionIO(): IntegrationSyncIO {
  return {
    getWordTemplatePath: async () => {
      const startupDir = await getWordStartupDir();
      return PathUtils.join(startupDir, WORD_TEMPLATE_FILE_NAME);
    },
    statSize: async (path) => {
      try {
        const info = await IOUtils.stat(path);
        return typeof info.size === "number" ? info.size : null;
      } catch {
        return null;
      }
    },
    readBytes: (path) => IOUtils.read(path),
    hashBytes: sha256Hex,
    listInstalledWpsDirs: () => getInstalledWPSAddinDirectories(),
    joinPath: (...segments) => PathUtils.join(...segments),
    installWord: async () => {
      const result = await installWordTemplate();
      return result.success
        ? { success: true }
        : { success: false, message: result.message };
    },
    installWps: async () => {
      const result = await installWPSAddin();
      return result.success
        ? { success: true }
        : { success: false, message: result.message };
    },
  };
}

async function loadIntegrationManifest(): Promise<IntegrationManifest | null> {
  const url = `chrome://${addon.data.config.addonRef}/content/${INTEGRATION_MANIFEST_RESOURCE_PATH}`;
  let raw: string;
  try {
    raw = await Zotero.File.getContentsFromURLAsync(url);
  } catch (error) {
    log.warn(
      "Integration manifest is not available; skipping front-end sync",
      error,
    );
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    log.error("Integration manifest is not valid JSON", error);
    return null;
  }
  const manifest = parseIntegrationManifest(parsed);
  if (!manifest) {
    log.error("Integration manifest has an unsupported shape");
    return null;
  }
  return manifest;
}

/**
 * Startup step: refresh installed front-ends that no longer match the bundle.
 * A missing manifest (development workspace without assembled integrations) is
 * a no-op, not a startup failure.
 */
export async function syncInstalledIntegrations(options?: {
  manifest?: IntegrationManifest;
  io?: IntegrationSyncIO;
}): Promise<IntegrationSyncSummary | null> {
  const manifest = options?.manifest ?? (await loadIntegrationManifest());
  if (!manifest) return null;

  const summary = await applyIntegrationManifest(
    manifest,
    options?.io ?? createProductionIO(),
  );
  log.info(
    `Front-end sync: word=${summary.word} wps=${summary.wps} (bundle ${manifest.pluginVersion})`,
  );
  return summary;
}
