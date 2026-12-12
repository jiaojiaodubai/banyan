#!/usr/bin/env node
/*
  Verify that the bundled front-end artifacts in `addon/content/integration`
  match their sources and each other.

  This is the local half of the bundle acceptance: it catches a stale dotm, a
  WPS bundle that was not rebuilt, a manifest that drifted from the files on
  disk, and a dotm whose ribbon disagrees with `Ribbon.xml`. The remote half
  (`scripts/verifyReleaseAssets.mjs`) downloads the published XPI and compares
  it with this same local state.

  Usage: node scripts/verifyIntegrations.mjs
  Exits non-zero on the first failed class of checks, after printing every
  failure it found.
*/
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { access, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const integrationRoot = path.join(rootDir, "addon", "content", "integration");
const manifestPath = path.join(integrationRoot, "integration-manifest.json");
const wordRepoDir = path.join(rootDir, "integrations", "Banyan-for-Word-VBA");
const wpsRepoDir = path.join(rootDir, "integrations", "Banyan-for-WPS");

const failures = [];
const passes = [];

function pass(message) {
  passes.push(message);
  console.log(`  PASS  ${message}`);
}

function fail(message) {
  failures.push(message);
  console.error(`  FAIL  ${message}`);
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fileBytes(filePath) {
  return readFile(filePath);
}

async function listRelativeFiles(baseDir, relativeDir = "") {
  const currentDir = path.join(baseDir, relativeDir);
  const entries = await readdir(currentDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const nextRelative = relativeDir
      ? path.posix.join(relativeDir, entry.name)
      : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(baseDir, nextRelative)));
    } else if (entry.isFile()) {
      files.push(nextRelative);
    }
  }
  return files;
}

function controlIds(xml) {
  const ids = new Set();
  for (const match of xml.matchAll(
    /<(?:button|toggleButton|menu|dynamicMenu)\b[^>]*\bid="([^"]+)"/g,
  )) {
    ids.add(match[1]);
  }
  return ids;
}

async function checkManifest() {
  if (!(await exists(manifestPath))) {
    fail("addon/content/integration/integration-manifest.json is missing (run pnpm integrations:build)");
    return null;
  }
  const raw = JSON.parse(await readFile(manifestPath, "utf8"));
  const pkg = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
  if (raw.schemaVersion !== 1) {
    fail(`integration manifest schemaVersion is ${raw.schemaVersion}, expected 1`);
    return null;
  }
  if (raw.pluginVersion !== pkg.version) {
    fail(
      `integration manifest pluginVersion ${raw.pluginVersion} != package.json ${pkg.version}`,
    );
  } else {
    pass(`integration manifest version matches package.json (${pkg.version})`);
  }
  return raw;
}

async function checkWord(manifest) {
  const bundledPath = path.join(integrationRoot, "Word", "Banyan.dotm");
  const sourcePath = path.join(wordRepoDir, "Banyan.dotm");
  if (!(await exists(bundledPath)) || !(await exists(sourcePath))) {
    fail("Word template missing in addon/content/integration or submodule");
    return;
  }

  const bundled = await fileBytes(bundledPath);
  const source = await fileBytes(sourcePath);
  if (!bundled.equals(source)) {
    fail("Bundled Word template differs from integrations/Banyan-for-Word-VBA/Banyan.dotm");
  } else {
    pass("Bundled Word template matches the submodule artifact byte-for-byte");
  }

  if (
    manifest.word.sha256 !== sha256(bundled) ||
    manifest.word.size !== bundled.length
  ) {
    fail("integration manifest Word digest does not match the bundled dotm");
  } else {
    pass("integration manifest Word digest matches the bundled dotm");
  }

  let ribbonSource;
  try {
    ribbonSource = await readFile(path.join(wordRepoDir, "Ribbon.xml"), "utf8");
  } catch {
    fail("integrations/Banyan-for-Word-VBA/Ribbon.xml is missing");
    return;
  }
  const handlers = await readFile(
    path.join(wordRepoDir, "src", "modRibbonCallbacks.bas"),
    "utf8",
  );
  const handlerIds = new Set(
    [...handlers.matchAll(/Case\s+"([^"]+)"/g)].map((match) => match[1]),
  );

  let zip;
  try {
    zip = new AdmZip(bundledPath);
  } catch (error) {
    fail(`Bundled Word template is not a readable package: ${String(error)}`);
    return;
  }
  const customUiEntry = zip.getEntry("customUI/customUI14.xml");
  if (!customUiEntry) {
    fail("Bundled Word template has no customUI/customUI14.xml");
    return;
  }
  const dotmIds = controlIds(zip.readAsText(customUiEntry));
  const ribbonIds = controlIds(ribbonSource);

  const missingInDotm = [...ribbonIds].filter((id) => !dotmIds.has(id));
  const missingInSource = [...dotmIds].filter((id) => !ribbonIds.has(id));
  if (missingInDotm.length) {
    fail(`Ribbon.xml controls missing from the dotm: ${missingInDotm.join(", ")}`);
  }
  if (missingInSource.length) {
    fail(`dotm controls missing from Ribbon.xml: ${missingInSource.join(", ")}`);
  }
  if (!missingInDotm.length && !missingInSource.length) {
    pass(`dotm ribbon controls match Ribbon.xml (${dotmIds.size} controls)`);
  }

  const unhandled = [...ribbonIds].filter((id) => !handlerIds.has(id));
  if (unhandled.length) {
    fail(`Ribbon controls without an OnAction handler: ${unhandled.join(", ")}`);
  } else {
    pass(`every ribbon control has an OnAction handler (${ribbonIds.size})`);
  }
}

async function checkWps(manifest) {
  const d = manifest.wps;
  const version = d.version;
  const expectedDirName = path.basename(d.dir);
  const bundledDir = path.join(integrationRoot, "WPS", expectedDirName);
  const sourceDir = path.join(wpsRepoDir, "release", expectedDirName);
  const addinManifestPath = path.join(integrationRoot, "WPS", "addin-manifest.json");

  if (!(await exists(bundledDir))) {
    fail(`Bundled WPS directory missing: addon/content/integration/WPS/${expectedDirName}`);
    return;
  }
  if (!(await exists(sourceDir))) {
    fail(`WPS submodule release directory missing: ${path.relative(rootDir, sourceDir)} (run npm run build)`);
  }

  const bundledFiles = await listRelativeFiles(bundledDir);
  const manifestFiles = Object.keys(d.files).sort();
  const declared = [...manifestFiles].sort();
  if (JSON.stringify(declared) !== JSON.stringify(bundledFiles)) {
    fail(
      `integration manifest WPS file list differs from disk (manifest ${declared.length}, disk ${bundledFiles.length})`,
    );
  } else {
    pass(`integration manifest lists all WPS bundle files (${bundledFiles.length})`);
  }

  let digestFailures = 0;
  for (const relativePath of bundledFiles) {
    const expected = d.files[relativePath];
    const bytes = await fileBytes(path.join(bundledDir, ...relativePath.split("/")));
    if (!expected || expected.sha256 !== sha256(bytes) || expected.size !== bytes.length) {
      digestFailures += 1;
      if (digestFailures <= 5) {
        fail(`WPS file digest mismatch: ${relativePath}`);
      }
    }
  }
  if (!digestFailures) {
    pass("every WPS bundle file matches its integration-manifest digest");
  }

  if (!(await exists(sourceDir))) {
    return;
  }
  const sourceFiles = await listRelativeFiles(sourceDir);
  if (JSON.stringify(sourceFiles) !== JSON.stringify(bundledFiles)) {
    fail("Bundled WPS file set differs from the WPS submodule release directory");
  } else {
    let sourceMismatch = 0;
    for (const relativePath of bundledFiles) {
      const bundled = await fileBytes(path.join(bundledDir, ...relativePath.split("/")));
      const source = await fileBytes(path.join(sourceDir, ...relativePath.split("/")));
      if (!bundled.equals(source)) {
        sourceMismatch += 1;
        if (sourceMismatch <= 5) {
          fail(`Bundled WPS file differs from submodule release: ${relativePath}`);
        }
      }
    }
    if (!sourceMismatch) {
      pass("Bundled WPS bundle is identical to the submodule release directory");
    }
  }

  const wpsPackage = JSON.parse(
    await readFile(path.join(wpsRepoDir, "package.json"), "utf8"),
  );
  if (wpsPackage.version !== version) {
    fail(`WPS package.json version ${wpsPackage.version} != manifest ${version}`);
  } else {
    pass(`WPS package version matches the bundle directory (${version})`);
  }

  const addinManifest = JSON.parse(await readFile(addinManifestPath, "utf8"));
  if (addinManifest.version !== version || addinManifest.resourceRoot !== `integration/WPS/${expectedDirName}`) {
    fail("WPS addin-manifest.json does not match the bundled directory/version");
  } else {
    pass("WPS addin-manifest.json matches the bundled directory/version");
  }
  const addinFiles = [...addinManifest.files].sort();
  if (JSON.stringify(addinFiles) !== JSON.stringify(bundledFiles)) {
    fail("WPS addin-manifest.json file list differs from the bundled files");
  } else {
    pass("WPS addin-manifest.json lists exactly the bundled files");
  }

  for (const required of ["index.html", "ui/preference.html", "ui/taskpane.html"]) {
    if (!(await exists(path.join(bundledDir, ...required.split("/"))))) {
      fail(`Required WPS UI entry is missing from the bundle: ${required}`);
    }
  }
  pass("WPS bundle contains the production UI entry pages");
}

async function main() {
  console.log("[verify:integrations] Checking bundled front-end artifacts...");
  const manifest = await checkManifest();
  if (manifest) {
    await checkWord(manifest);
    await checkWps(manifest);
  }
  console.log("");
  if (failures.length) {
    console.error(
      `[verify:integrations] ${failures.length} failure(s); ${passes.length} check(s) passed.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`[verify:integrations] OK (${passes.length} checks).`);
}

main().catch((error) => {
  console.error("[verify:integrations] Failed:", error);
  process.exitCode = 1;
});
