import { createLogger } from "../utils/logger";
import { useL10n } from "../utils/locale";
import {
  loadIntegrationManifest,
  type IntegrationManifest,
  isWpsVersion,
  fileMatches,
  treeMatches,
  replaceIntegration,
} from "./integrationFiles";

const log = createLogger("integration");
const t = useL10n(["preferences.ftl"]);
export type WPSAddinInstallResult =
  | {
      success: true;
      targetDir: string;
    }
  | {
      success: false;
      message: string;
    };

export type WPSAddinUninstallResult =
  | {
      success: true;
      removedDirs: string[];
    }
  | {
      success: false;
      message: string;
    };

export type WordTemplateInstallResult =
  | {
      success: true;
      targetDir: string;
      targetPath: string;
    }
  | {
      success: false;
      message: string;
    };

export type WordTemplateUninstallResult =
  | {
      success: true;
      removedPath: string | null;
    }
  | {
      success: false;
      message: string;
    };

// ── Word .dotm template helpers ──────────────────────────────
// Word auto-loads every global template placed in its STARTUP folder, so the
// VBA `Banyan.dotm` add-in can be distributed with the same file-copy model as
// the WPS add-in: bundle the binary in addon/content and copy it into the
// user's Word startup folder on install (no registry catalog, SMB share, or
// elevated PowerShell needed).
const WORD_TEMPLATE_FILE_NAME = "Banyan.dotm";
// Default per-user startup folder. Word honors a `STARTUP-PATH` value under
// `HKCU\Software\Microsoft\Office\<version>\Word\Options` as an override.
const WORD_STARTUP_SUB_PATH = ["Microsoft", "Word", "STARTUP"] as const;
// macOS Word reads startup templates from the Office group container.
const WORD_MAC_STARTUP_PATH_SEGMENTS = [
  "Library",
  "Group Containers",
  "UBF8T346G9.Office",
  "User Content",
  "Startup",
  "Word",
] as const;
// Office versions to probe for a `STARTUP-PATH` override; 16.0 covers
// Click-to-Run Microsoft 365 and recent Office 2016+ installations.
const WORD_OFFICE_VERSION_FALLBACKS = ["16.0"] as const;

/**
 * Read the `STARTUP-PATH` override under the first installed Office version's
 * Word\Options key, or null when no version sets it.
 */
async function getWindowsWordStartupPathOverrideOrNull(): Promise<
  string | null
> {
  const rootKey = Ci.nsIWindowsRegKey.ROOT_KEY_CURRENT_USER;
  const accessRead = Ci.nsIWindowsRegKey.ACCESS_READ;
  if (rootKey === undefined || accessRead === undefined) {
    return null;
  }

  const versions = await findOfficeVersions();
  for (const version of versions) {
    const key = createWindowsRegKey();
    try {
      key.open(
        rootKey,
        `Software\\Microsoft\\Office\\${version}\\Word\\Options`,
        accessRead,
      );
      if (key.hasValue("STARTUP-PATH")) {
        const value = key.readStringValue("STARTUP-PATH").trim();
        if (value) {
          return value;
        }
      }
    } catch {
      // The Word Options key is absent for this Office version; keep probing.
    } finally {
      try {
        key.close();
      } catch {
        // Ignore close errors for unopened registry keys.
      }
    }
  }
  return null;
}

async function getWindowsWordStartupDir(): Promise<string> {
  const override = await getWindowsWordStartupPathOverrideOrNull();
  if (override) {
    return override;
  }
  return PathUtils.join(getWindowsAppDataDir(), ...WORD_STARTUP_SUB_PATH);
}

function getMacWordStartupDir(): string {
  return PathUtils.join(getHomeDir(), ...WORD_MAC_STARTUP_PATH_SEGMENTS);
}

export async function getWordStartupDir(): Promise<string> {
  switch (Services.appinfo.OS) {
    case "WINNT":
      return getWindowsWordStartupDir();
    case "Darwin":
      return getMacWordStartupDir();
    default:
      throw new Error(
        "Word .dotm template installation is supported only on Windows and macOS.",
      );
  }
}

async function findOfficeVersions(): Promise<string[]> {
  const localAppData = Services.env.get("LOCALAPPDATA");
  if (!localAppData) return [...WORD_OFFICE_VERSION_FALLBACKS];

  const officeRoot = PathUtils.join(localAppData, "Microsoft", "Office");
  if (!(await IOUtils.exists(officeRoot))) {
    return [...WORD_OFFICE_VERSION_FALLBACKS];
  }

  const detected = (await IOUtils.getChildren(officeRoot))
    .map((p) => PathUtils.filename(p))
    .filter((name) => /^\d+\.\d+$/.test(name))
    .sort((a, b) => {
      const [aMajor, aMinor] = a.split(".").map(Number);
      const [bMajor, bMinor] = b.split(".").map(Number);
      if (aMajor !== bMajor) return bMajor - aMajor;
      return bMinor - aMinor;
    });

  for (const version of WORD_OFFICE_VERSION_FALLBACKS) {
    if (!detected.includes(version)) {
      detected.push(version);
    }
  }

  return detected;
}

function createWindowsRegKey(): nsIWindowsRegKey {
  return Cc["@mozilla.org/windows-registry-key;1"].createInstance(
    Ci.nsIWindowsRegKey,
  );
}

function getHomeDir(): string {
  const home = Services.env.get("HOME") || Services.env.get("USERPROFILE");
  if (home) {
    return home;
  }

  try {
    return Services.dirsvc.get("Home", Ci.nsIFile).path;
  } catch {
    throw new Error("Cannot resolve user home directory.");
  }
}

function getWindowsAppDataDir(): string {
  const appData = Services.env.get("APPDATA");
  if (appData) {
    return appData;
  }

  try {
    return Services.dirsvc.get("AppData", Ci.nsIFile).path;
  } catch {
    throw new Error("Cannot resolve APPDATA directory.");
  }
}

export function getWPSJsaddonsDir(): string {
  let resolved: string;
  switch (Services.appinfo.OS) {
    case "WINNT":
      resolved = PathUtils.join(
        getWindowsAppDataDir(),
        "kingsoft",
        "wps",
        "jsaddons",
      );
      break;
    case "Darwin":
      resolved = PathUtils.join(
        getHomeDir(),
        "Library",
        "Containers",
        "com.kingsoft.wpsoffice.mac",
        "Data",
        ".kingsoft",
        "wps",
        "jsaddons",
      );
      break;
    default:
      resolved = PathUtils.join(
        getHomeDir(),
        ".local",
        "share",
        "Kingsoft",
        "wps",
        "jsaddons",
      );
      break;
  }

  return resolved;
}

function formatInstallError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

type Action = "sync" | "install" | "uninstall";
export type SyncOutcome =
  "skipped-absent" | "current" | "updated" | "failed" | "protected";
type Outcome = { status: SyncOutcome; path: string };

export class UnmanagedIntegration extends Error {
  constructor(path: string) {
    super(t("prefs-addon-protected", { args: { path } }));
  }
}

async function bundle(): Promise<IntegrationManifest> {
  const manifest = await loadIntegrationManifest();
  if (!manifest) throw new Error("Integration manifest unavailable");
  return manifest;
}

async function checkPath(path: string, type: "regular" | "directory") {
  if (
    Zotero.File.pathToFile(path).isSymlink() ||
    (await IOUtils.stat(path)).type !== type
  )
    throw new UnmanagedIntegration(path);
}

function download(relative: string, target: string): Promise<void> {
  return Zotero.File.download(
    `chrome://${addon.data.config.addonRef}/content/integration/${relative}`,
    target,
  );
}

export async function manageWord(
  action: Action,
  manifest: IntegrationManifest,
): Promise<Outcome> {
  if (action === "sync" && !["WINNT", "Darwin"].includes(Services.appinfo.OS)) {
    return { status: "skipped-absent", path: "" };
  }
  const parent = await getWordStartupDir();
  const path = PathUtils.join(parent, WORD_TEMPLATE_FILE_NAME);
  const exists = await IOUtils.exists(path);
  if (!exists && action !== "install")
    return { status: "skipped-absent", path };

  const current = manifest.word;
  if (exists) {
    await checkPath(path, "regular");
    if (action !== "uninstall" && (await fileMatches(path, current)))
      return { status: "current", path };
  } else {
    await IOUtils.makeDirectory(parent, {
      createAncestors: true,
      ignoreExisting: true,
    });
  }
  await replaceIntegration({
    parent,
    previous: exists ? [path] : [],
    checkPrevious: (backup) => checkPath(backup, "regular"),
    next:
      action === "uninstall"
        ? undefined
        : {
            target: path,
            stage: (staged) => download(current.path, staged),
            matches: (staged) => fileMatches(staged, current),
          },
  });
  return { status: "updated", path };
}

type WpsBundle = IntegrationManifest["wps"];

function directoryName(bundle: WpsBundle): string {
  return bundle.name + "_" + bundle.version;
}

/** Address a registration by exact name, type, version and local URL. Never
 * delete an unrelated directory or rewrite an ambiguous registration. */
export function readWpsRegistration(xml: string | null, file: string) {
  const doc = new DOMParser().parseFromString(
    xml ?? '<?xml version="1.0" encoding="UTF-8"?>\n<jsplugins/>',
    "text/xml",
  );
  const root = doc.documentElement;
  if (root?.nodeName !== "jsplugins")
    throw new Error("Invalid WPS publish.xml");
  const nodes: Element[] = [];
  const otherUrls = new Set<string | null>();
  for (const node of root.querySelectorAll("jsplugin")) {
    if (
      node.getAttribute("name") === "Banyan" &&
      node.getAttribute("type") === "wps"
    )
      nodes.push(node);
    else otherUrls.add(node.getAttribute("url"));
  }
  const existing = nodes[0];
  const version = existing?.getAttribute("version") ?? "";
  const url = existing?.getAttribute("url");
  if (
    existing &&
    (nodes.length !== 1 ||
      existing.parentNode !== root ||
      !isWpsVersion(version) ||
      url !== "Banyan_" + version ||
      otherUrls.has(url))
  )
    throw new UnmanagedIntegration(file);

  return {
    url,
    otherUrls,
    render(next: WpsBundle | null) {
      if (!next) existing?.remove();
      else {
        const node = existing ?? doc.createElement("jsplugin");
        if (!existing) {
          node.setAttribute("type", "wps");
          node.setAttribute("enable", "enable_dev");
          node.setAttribute("install", "null");
          node.setAttribute("name", next.name);
          root.appendChild(node);
        }
        node.setAttribute("url", directoryName(next));
        node.setAttribute("version", next.version);
      }
      return new XMLSerializer().serializeToString(doc);
    },
  };
}

async function stageWps(path: string, bundle: WpsBundle): Promise<void> {
  await IOUtils.makeDirectory(path);
  for (const file of Object.keys(bundle.files)) {
    const segments = file.split("/");
    const filename = segments.pop()!;
    const parent = segments.length ? PathUtils.join(path, ...segments) : path;
    if (parent !== path)
      await IOUtils.makeDirectory(parent, {
        createAncestors: true,
        ignoreExisting: true,
      });
    await download(bundle.dir + "/" + file, PathUtils.join(parent, filename));
  }
}

async function readRegistration(path: string): Promise<string | null> {
  if (!(await IOUtils.exists(path))) return null;
  await checkPath(path, "regular");
  return IOUtils.readUTF8(path);
}

// A damaged or missing manifest is repairable. An explicit different Name
// identifies another add-in, even if its directory resembles ours.
async function checkWpsDirectory(path: string) {
  await checkPath(path, "directory");
  const file = PathUtils.join(path, "manifest.xml");
  if (!(await IOUtils.exists(file))) return;
  await checkPath(file, "regular");
  const xml = new TextDecoder().decode(await IOUtils.read(file));
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const name = doc.querySelector("JsPlugin > Name")?.textContent?.trim();
  if (name && name !== "Banyan") throw new UnmanagedIntegration(path);
}

// Recover a legacy installation without publish.xml. Only a single official
// version directory is unambiguous. A prefix alone never establishes ownership.
async function findLegacyWps(parent: string, otherUrls: Set<string | null>) {
  if (!(await IOUtils.exists(parent))) return null;
  let found: string | null = null;
  for (const path of await IOUtils.getChildren(parent)) {
    const name = PathUtils.filename(path);
    if (
      !name.startsWith("Banyan_") ||
      !isWpsVersion(name.slice("Banyan_".length)) ||
      otherUrls.has(name)
    )
      continue;
    if (found) throw new UnmanagedIntegration(parent);
    found = path;
  }
  return found;
}

export async function manageWps(
  action: Action,
  manifest: IntegrationManifest,
): Promise<Outcome> {
  const current = manifest.wps;
  const parent = getWPSJsaddonsDir();
  const file = PathUtils.join(parent, "publish.xml");
  const xml = await readRegistration(file);
  const registration = readWpsRegistration(xml, file);
  const target = PathUtils.join(parent, directoryName(current));
  const path = registration.url
    ? PathUtils.join(parent, registration.url)
    : await findLegacyWps(parent, registration.otherUrls);
  if (!path && action !== "install")
    return { status: "skipped-absent", path: target };
  const removing = action === "uninstall";
  if (!removing && registration.otherUrls.has(directoryName(current)))
    throw new UnmanagedIntegration(file);
  const previous: string[] = [];
  if (path && (await IOUtils.exists(path))) {
    await checkWpsDirectory(path);
    previous.push(path);
  }
  if (!removing && path !== target && (await IOUtils.exists(target))) {
    await checkWpsDirectory(target);
    previous.push(target);
  }
  const matches =
    !removing &&
    previous.includes(target) &&
    (await treeMatches(target, current));
  if (matches && registration.url === directoryName(current))
    return { status: "current", path: target };

  if (!path)
    await IOUtils.makeDirectory(parent, {
      createAncestors: true,
      ignoreExisting: true,
    });
  const updateRegistration = removing
    ? !!registration.url
    : registration.url !== directoryName(current);
  await replaceIntegration({
    parent,
    previous: previous.filter((entry) => !matches || entry !== target),
    checkPrevious: checkWpsDirectory,
    next:
      removing || matches
        ? undefined
        : {
            target,
            stage: (staged) => stageWps(staged, current),
            matches: (staged) => treeMatches(staged, current),
          },
    register: async (temporaryFile) => {
      if ((await readRegistration(file)) !== xml)
        throw new UnmanagedIntegration(file);
      if (updateRegistration)
        await IOUtils.writeUTF8(
          file,
          registration.render(removing ? null : current),
          { tmpPath: temporaryFile },
        );
    },
  });
  return {
    status: "updated",
    path: removing && path ? path : target,
  };
}

function failure(error: unknown) {
  log.error("Integration operation failed", error);
  return { success: false as const, message: formatInstallError(error) };
}

export async function installWPSAddin(): Promise<WPSAddinInstallResult> {
  try {
    const result = await manageWps("install", await bundle());
    return { success: true, targetDir: result.path };
  } catch (error) {
    return failure(error);
  }
}
export async function uninstallWPSAddin(): Promise<WPSAddinUninstallResult> {
  try {
    const result = await manageWps("uninstall", await bundle());
    return {
      success: true,
      removedDirs: result.status === "updated" ? [result.path] : [],
    };
  } catch (error) {
    return failure(error);
  }
}
export async function installWordTemplate(): Promise<WordTemplateInstallResult> {
  try {
    const result = await manageWord("install", await bundle());
    return {
      success: true,
      targetPath: result.path,
      targetDir: PathUtils.parent(result.path)!,
    };
  } catch (error) {
    return failure(error);
  }
}
export async function uninstallWordTemplate(): Promise<WordTemplateUninstallResult> {
  try {
    const result = await manageWord("uninstall", await bundle());
    return {
      success: true,
      removedPath: result.status === "updated" ? result.path : null,
    };
  } catch (error) {
    return failure(error);
  }
}
