import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const presetsDir = path.join(rootDir, "addon", "content", "styleEditor", "presets");
const outputJSONPath = path.join(presetsDir, "presets-manifest.json");

async function main() {
  const check = process.argv.includes("--check");
  const entries = await readdir(presetsDir, { withFileTypes: true });
  const jsFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  if (!jsFiles.length) {
    throw new Error(`No .js preset files found in ${presetsDir}.`);
  }

  const output = `${JSON.stringify(jsFiles, null, 2)}\n`;
  const relative = path.relative(rootDir, outputJSONPath);
  if (check) {
    let current = "";
    try {
      current = await readFile(outputJSONPath, "utf8");
    } catch {
      throw new Error(`${relative} is missing; run pnpm gen:presets-manifest`);
    }
    if (current !== output) throw new Error(`${relative} is stale; run pnpm gen:presets-manifest`);
    console.log(`[gen:presets-manifest] ${relative} is up to date with ${jsFiles.length} files.`);
    return;
  }

  await writeFile(outputJSONPath, output, "utf8");
  console.log(
    `[gen:presets-manifest] Generated ${relative} with ${jsFiles.length} files.`,
  );
}

main().catch((error) => {
  console.error("[gen:presets-manifest] Failed:", error);
  process.exitCode = 1;
});
