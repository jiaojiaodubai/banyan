#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanTodos } from "./checkTodos.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TEMPLATE = readFileSync(new URL("../docs/templates/FEATURE.md", import.meta.url), "utf8");

function specPath(key, root) {
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(key) || key === "README") {
    throw new Error("Use an uppercase feature name such as STYLE_MIGRATION");
  }
  return path.join(root, "dev", "features", key + ".md");
}

export function createFeature(key, root = ROOT) {
  const file = specPath(key, root);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, TEMPLATE.replace(/^# .*/m, "# " + key), { flag: "wx" });
  return file;
}

// Keep the section numbers of existing local records. Subheadings and prose
// can vary by feature, and the maintainer reviews the substance.
function sections(text) {
  // A Markdown example inside a code fence is not a section of the spec.
  const prose = text.replace(/^(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*\r?$/gm, "[code]");
  return prose.split(/^## /m).slice(1).map((section) => {
    const [heading, ...lines] = section.split(/\r?\n/);
    return {
      heading,
      number: heading.match(/^\d+\./)?.[0],
      body: lines.filter((line) => !line.startsWith("###")).join("\n").trim(),
    };
  });
}

export function checkFeature(key, root = ROOT) {
  const file = specPath(key, root);
  const text = readFileSync(file, "utf8");
  const actual = sections(text.replace(/<!--[\s\S]*?-->/g, ""));
  const errors = [];
  for (const { heading, number, body: prompt } of sections(TEMPLATE)) {
    const matches = actual.filter((section) => section.number === number);
    if (matches.length !== 1) errors.push(`Expected one section for ${heading}`);
    else if (!matches[0].body || matches[0].body.includes(prompt)) {
      errors.push(`Fill in ${heading}`);
    }
  }
  for (const task of scanTodos(file, text)) {
    if (task.invalid.length) errors.push(`Line ${task.line} invalid ${task.invalid.join(", ")}`);
  }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, key, ...extra] = process.argv.slice(2);
  try {
    if (!key || extra.length || !["new", "check"].includes(action)) {
      throw new Error("Usage: pnpm feature:new NAME or pnpm check:feature NAME");
    }
    if (action === "new") {
      process.stdout.write(`Created ${path.relative(ROOT, createFeature(key))}\n`);
    } else {
      const errors = checkFeature(key);
      if (errors.length) throw new Error(errors.join("\n"));
      process.stdout.write(`check:feature ${key} passed\n`);
    }
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
