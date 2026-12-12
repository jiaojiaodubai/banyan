#!/usr/bin/env node
/*
  Remote half of the bundle acceptance: download the XPI published for a tag
  and prove it is byte-consistent with the local workspace.

  Checks:
  - the local tag and the pushed tag resolve to the same commit;
  - the release asset's sha512 matches the update channel (`update-beta.json`
    for prereleases, `update.json` otherwise) and its version matches the tag;
  - the XPI contains exactly the locally assembled front-end artifacts
    (`addon/content/integration`), including the build-generated
    `integration-manifest.json`;
  - the XPI's own manifest version matches package.json.

  Usage: node scripts/verifyReleaseAssets.mjs <tag> [--asset <path>]
  If `--asset` points at an already downloaded XPI, the network download is
  skipped (still verifies the update channel over the network).
*/
import AdmZip from "adm-zip";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const integrationRoot = path.join(rootDir, "addon", "content", "integration");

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

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha512Hex(bytes) {
  return createHash("sha512").update(bytes).digest("hex");
}

function git(args) {
  return execFileSync("git", args, { cwd: rootDir, encoding: "utf8" }).trim();
}

function getRepoSlug() {
  const url = git(["remote", "get-url", "origin"]);
  const match = url.match(/github\.com[:/]([^/]+)\/([^/.]+)(?:\.git)?$/);
  if (!match) throw new Error(`Cannot parse GitHub repository from ${url}`);
  return `${match[1]}/${match[2]}`;
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function listRelativeFiles(baseDir, relativeDir = "") {
  const entries = await readdir(path.join(baseDir, relativeDir), {
    withFileTypes: true,
  });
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

async function download(url) {
  console.log(`  ....  GET ${url}`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function parseArgs(argv) {
  const args = { tag: null, assetPath: null, channelPath: null };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--asset") {
      args.assetPath = argv[index + 1] ?? null;
      index += 1;
    } else if (argument === "--channel") {
      args.channelPath = argv[index + 1] ?? null;
      index += 1;
    } else if (!args.tag) {
      args.tag = argument;
    }
  }
  return args;
}

async function verifyTag(tag) {
  const localTagCommit = git(["rev-parse", `${tag}^{}`]);
  const remoteRef = git(["ls-remote", "origin", `refs/tags/${tag}^{}`]);
  if (!remoteRef) {
    fail(`Tag ${tag} is not pushed to origin`);
    return null;
  }
  const remoteTagCommit = remoteRef.split(/\s+/)[0];
  if (localTagCommit !== remoteTagCommit) {
    fail(`Tag ${tag}: local commit ${localTagCommit} != remote ${remoteTagCommit}`);
    return null;
  }
  pass(`Tag ${tag} resolves to the same commit locally and on origin (${localTagCommit})`);
  return localTagCommit;
}

async function verifyUpdateChannel(repoSlug, tag, xpiBytes, channelPath) {
  const pkg = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
  const prerelease = pkg.version.includes("-");
  const updateFile = prerelease ? "update-beta.json" : "update.json";
  const channel = channelPath
    ? JSON.parse(await readFile(channelPath, "utf8"))
    : JSON.parse(
        (
          await download(
            `https://github.com/${repoSlug}/releases/download/release/${updateFile}`,
          )
        ).toString("utf8"),
      );
  const update = channel.addons?.["banyan@jiaojiaodubai"]?.updates?.[0];
  if (!update) {
    fail(`${updateFile} has no banyan@jiaojiaodubai update entry`);
    return;
  }
  if (`v${update.version}` !== tag) {
    fail(`${updateFile} version ${update.version} does not match tag ${tag}`);
  } else {
    pass(`${updateFile} points at ${tag}`);
  }
  const expectedHash = String(update.update_hash ?? "");
  if (expectedHash !== `sha512:${sha512Hex(xpiBytes)}`) {
    fail(`${updateFile} update_hash does not match the downloaded XPI`);
  } else {
    pass(`${updateFile} update_hash matches the downloaded XPI`);
  }
}

async function verifyXpi(manifest, xpiBytes) {
  const zip = new AdmZip(xpiBytes);
  const xpiManifestEntry = zip.getEntry("manifest.json");
  if (!xpiManifestEntry) {
    fail("XPI has no manifest.json");
    return;
  }
  const xpiManifest = JSON.parse(zip.readAsText(xpiManifestEntry));
  const localManifest = JSON.parse(
    await readFile(path.join(integrationRoot, "integration-manifest.json"), "utf8"),
  );
  if (xpiManifest.version !== localManifest.pluginVersion) {
    fail(`XPI version ${xpiManifest.version} != local bundle ${localManifest.pluginVersion}`);
  } else {
    pass(`XPI version matches the local bundle (${xpiManifest.version})`);
  }

  const remoteWordEntry = zip.getEntry("content/integration/Word/Banyan.dotm");
  if (!remoteWordEntry) {
    fail("XPI has no content/integration/Word/Banyan.dotm");
  } else {
    const remoteWord = remoteWordEntry.getData();
    const localWord = await readFile(
      path.join(integrationRoot, "Word", "Banyan.dotm"),
    );
    if (!remoteWord.equals(localWord)) {
      fail("XPI Word template differs from the local bundled dotm");
    } else {
      pass("XPI Word template is identical to the local bundled dotm");
    }
    if (
      localManifest.word.sha256 !== sha256(remoteWord) ||
      localManifest.word.size !== remoteWord.length
    ) {
      fail("XPI Word template does not match integration-manifest.json");
    }
  }

  const remoteIntegrationManifestEntry = zip.getEntry(
    "content/integration/integration-manifest.json",
  );
  if (!remoteIntegrationManifestEntry) {
    fail("XPI has no content/integration/integration-manifest.json");
  } else {
    const remoteIntegrationManifest = JSON.parse(
      zip.readAsText(remoteIntegrationManifestEntry),
    );
    if (JSON.stringify(remoteIntegrationManifest) !== JSON.stringify(localManifest)) {
      fail("XPI integration-manifest.json differs from the local one");
    } else {
      pass("XPI integration manifest matches the local manifest");
    }
  }

  const remoteWpsRoot = `content/integration/WPS/${path.basename(manifest.wps.dir)}`;
  const localWpsDir = path.join(
    integrationRoot,
    "WPS",
    path.basename(manifest.wps.dir),
  );
  const localFiles = await listRelativeFiles(localWpsDir);
  const remoteFiles = zip
    .getEntries()
    .map((entry) => entry.entryName)
    .filter((name) => name.startsWith(`${remoteWpsRoot}/`) && !name.endsWith("/"))
    .map((name) => name.slice(remoteWpsRoot.length + 1))
    .sort();
  if (JSON.stringify(localFiles) !== JSON.stringify(remoteFiles)) {
    fail(
      `XPI WPS file set differs from local (remote ${remoteFiles.length}, local ${localFiles.length})`,
    );
  } else {
    let mismatches = 0;
    for (const relativePath of localFiles) {
      const remoteBytes = zip.readFile(`${remoteWpsRoot}/${relativePath}`);
      const localBytes = await readFile(
        path.join(localWpsDir, ...relativePath.split("/")),
      );
      if (!remoteBytes || !Buffer.from(remoteBytes).equals(localBytes)) {
        mismatches += 1;
        if (mismatches <= 5) fail(`XPI WPS file differs from local: ${relativePath}`);
      }
    }
    if (!mismatches) {
      pass(`XPI WPS bundle is identical to the local bundle (${localFiles.length} files)`);
    }
  }

  const remoteAddinManifestEntry = zip.getEntry(
    "content/integration/WPS/addin-manifest.json",
  );
  const localAddinManifestPath = path.join(
    integrationRoot,
    "WPS",
    "addin-manifest.json",
  );
  if (!remoteAddinManifestEntry || !(await exists(localAddinManifestPath))) {
    fail("XPI or local workspace is missing WPS addin-manifest.json");
  } else if (
    !zip.readFile(remoteAddinManifestEntry).equals(
      await readFile(localAddinManifestPath),
    )
  ) {
    fail("XPI WPS addin-manifest.json differs from the local one");
  } else {
    pass("XPI WPS addin-manifest.json matches the local one");
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.tag) {
    console.error(
      "Usage: node scripts/verifyReleaseAssets.mjs <tag> [--asset <banyan.xpi>] [--channel <update-beta.json>]",
    );
    process.exitCode = 1;
    return;
  }
  const manifestPath = path.join(integrationRoot, "integration-manifest.json");
  if (!(await exists(manifestPath))) {
    console.error(
      "[verify:release-assets] addon/content/integration/integration-manifest.json is missing; run pnpm integrations:build first.",
    );
    process.exitCode = 1;
    return;
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const repoSlug = getRepoSlug();
  console.log(`[verify:release-assets] Checking ${repoSlug} tag ${args.tag}...`);

  await verifyTag(args.tag);

  const xpiBytes = args.assetPath
    ? await readFile(args.assetPath)
    : await download(
        `https://github.com/${repoSlug}/releases/download/${args.tag}/banyan.xpi`,
      );
  console.log(`  ....  XPI sha256 ${sha256(xpiBytes)} (${xpiBytes.length} bytes)`);

  await verifyUpdateChannel(repoSlug, args.tag, xpiBytes, args.channelPath);
  await verifyXpi(manifest, xpiBytes);

  console.log("");
  if (failures.length) {
    console.error(
      `[verify:release-assets] ${failures.length} failure(s); ${passes.length} check(s) passed.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`[verify:release-assets] OK (${passes.length} checks).`);
}

main().catch((error) => {
  console.error("[verify:release-assets] Failed:", error);
  process.exitCode = 1;
});
