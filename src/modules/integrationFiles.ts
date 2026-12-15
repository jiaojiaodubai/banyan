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
  if (!word || word.path !== "Word/Banyan.dotm") {
    return null;
  }
  const wordPath = word.path;
  if (!isFileDigest(word)) {
    return null;
  }

  const wps = manifest.wps as Record<string, unknown> | undefined;
  if (
    !wps ||
    wps.name !== "Banyan" ||
    typeof wps.version !== "string" ||
    !isWpsVersion(wps.version) ||
    wps.dir !== `WPS/Banyan_${wps.version}` ||
    !wps.files ||
    Array.isArray(wps.files) ||
    typeof wps.files !== "object"
  ) {
    return null;
  }
  const files: Record<string, FileDigest> = {};
  for (const [relativePath, digest] of Object.entries(
    wps.files as Record<string, unknown>,
  )) {
    if (
      relativePath
        .split("/")
        .some(
          (part) =>
            !part || part === "." || part === ".." || /[\\:]/.test(part),
        )
    )
      return null;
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
      dir: `WPS/Banyan_${wps.version}`,
      files,
    },
  };
}

export async function loadIntegrationManifest(): Promise<IntegrationManifest | null> {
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

export function isWpsVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version);
}

export async function fileMatches(
  path: string,
  expected: FileDigest,
): Promise<boolean> {
  if (Zotero.File.pathToFile(path).isSymlink()) return false;
  const info = await IOUtils.stat(path);
  return (
    info.type === "regular" &&
    info.size === expected.size &&
    (await IOUtils.computeHexDigest(path, "sha256")) === expected.sha256
  );
}

/** Match all files and directories, including unexpected empty directories.
 * Never follow a link or descend into a directory outside the manifest. */
export async function treeMatches(
  root: string,
  expected: IntegrationManifest["wps"],
): Promise<boolean> {
  const paths = Object.keys(expected.files);
  const directories = new Set<string>([""]);
  for (const name of paths) {
    let slash = name.indexOf("/");
    while (slash !== -1) {
      directories.add(name.slice(0, slash));
      slash = name.indexOf("/", slash + 1);
    }
  }

  const pending = [""];
  let count = 0;
  while (pending.length) {
    const relative = pending.pop()!;
    const dir = relative ? PathUtils.join(root, ...relative.split("/")) : root;
    if (
      Zotero.File.pathToFile(dir).isSymlink() ||
      (await IOUtils.stat(dir)).type !== "directory"
    )
      return false;
    for (const path of await IOUtils.getChildren(dir)) {
      const name = PathUtils.filename(path);
      const key = relative ? relative + "/" + name : name;
      if (directories.has(key)) pending.push(key);
      else if (
        !Object.hasOwn(expected.files, key) ||
        !(await fileMatches(path, expected.files[key]))
      )
        return false;
      count++;
    }
  }
  return count === paths.length + directories.size - 1;
}

type Replacement = {
  parent: string;
  previous: string[];
  checkPrevious: (backup: string) => Promise<void>;
  next?: {
    target: string;
    stage: (path: string) => Promise<void>;
    matches: (path: string) => Promise<boolean>;
  };
  register?: (temporaryFile: string) => Promise<void>;
};

/**
 * Stage and verify before touching an installed copy. Re-check ownership
 * after renaming it in case it was replaced during staging. Publish the WPS
 * registration last, through an atomic write. If rollback itself fails,
 * keep the entire workspace so the user can recover the original.
 */
export async function replaceIntegration({
  parent,
  previous,
  checkPrevious,
  next,
  register,
}: Replacement): Promise<void> {
  const workspace = await IOUtils.createUniqueDirectory(
    parent,
    ".banyan-install",
  );
  const staged = PathUtils.join(workspace, "new");
  const move = (from: string, to: string) =>
    IOUtils.move(from, to, { noOverwrite: true });
  const backups: { path: string; backup: string }[] = [];
  let published = false;
  let retain = false;
  try {
    if (next) {
      await next.stage(staged);
      if (!(await next.matches(staged)))
        throw new Error("Bundled integration failed verification");
    }
    for (const path of previous) {
      const backup = PathUtils.join(workspace, "original-" + backups.length);
      await move(path, backup);
      backups.push({ path, backup });
      await checkPrevious(backup);
    }
    if (next) {
      await move(staged, next.target);
      published = true;
    }
    await register?.(PathUtils.join(workspace, "publish.xml"));
  } catch (error) {
    try {
      if (published && next) await move(next.target, staged);
      for (const { path, backup } of backups.reverse())
        await move(backup, path);
    } catch (rollbackError) {
      retain = true;
      log.error("Could not restore the original integration", rollbackError);
      throw new Error(`Rollback failed. Recovery files: ${workspace}`, {
        cause: rollbackError,
      });
    }
    throw error;
  } finally {
    if (!retain) {
      try {
        await IOUtils.remove(workspace, { recursive: true });
      } catch (error) {
        log.warn("Could not remove the integration staging directory", error);
      }
    }
  }
}
