#!/usr/bin/env node
/**
 * Release-materials gate (C2, RLS-0..RLS-5).
 *
 * Usage:
 *   node scripts/checkReleaseMaterials.mjs --preflight [--strict]
 *   node scripts/checkReleaseMaterials.mjs --tag v0.6.0-beta.3 [--deps] [--submodules]
 *   node scripts/checkReleaseMaterials.mjs --commit <sha> [--prev-tag <tag>]
 *
 * Exit codes: 0 pass, 1 violation, 2 argument/mode error, 3 inconclusive
 * (network/contract unavailable; release gates fail closed).
 *
 * `--commit` is object-only: it reads package.json, CHANGELOG.md, config and trees from
 * git objects and never from the worktree, node_modules or the registry. `--commit` and
 * `--deps` are mutually exclusive (exit 2, fixed stderr) because dependencies can only be
 * checked against a live tag/worktree.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// changelogen 0.6.2 searches anywhere in the subject. Keep the original
// type casing for its case-sensitive group lookup and skip :shortcodes:.
const CONVENTIONAL_SUBJECT = /(?::.+: *)?([a-z]+)(?:\((.+)\))?!?: (.+)/i;
const VERSION_TAG =
  /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const COMMITS_MARKER_HINT = /<!--\s*commits:/i;
const COMMITS_MARKER = /\s*<!--\s*commits:\s*([\s\S]*?)\s*-->\s*$/i;
const FULL_SHA = /^[0-9a-f]{40}$/i;

function fail(code, errors) {
  return { code, errors };
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function exactOrDirectory(allowed, file) {
  return allowed.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
}

function parseSubject(subject) {
  const match = CONVENTIONAL_SUBJECT.exec(subject);
  if (!match) return null;
  return { type: match[1], scope: match[2] ?? "", description: match[3] };
}

function tokens(value) {
  return value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
}

function sectionTitle(value) {
  return value.replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
}

function releaseSection(changelog, version) {
  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const headingIndex = lines.findIndex(
    (line) => line.trim().split(/\s+/).slice(0, 2).join(" ") === "## v" + version,
  );
  if (headingIndex < 0) return null;
  let end = lines.length;
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    if (/^#{1,2}\s/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(headingIndex + 1, end);
}

function parseMarker(bullet) {
  const text = bullet.text;
  if (!COMMITS_MARKER_HINT.test(text)) return;
  const match = COMMITS_MARKER.exec(text);
  const before = match ? text.slice(0, match.index) : "";
  if (!match || COMMITS_MARKER_HINT.test(before)) {
    bullet.markerError = `invalid commits marker at end of entry: ${text}`;
    bullet.marker = [];
    return;
  }
  const raw = match[1].trim();
  const refs = raw ? raw.split(/\s+/) : [];
  if (!refs.length || !refs.every((ref) => FULL_SHA.test(ref))) {
    bullet.markerError = `invalid commits marker (expected full 40-character SHAs): ${text}`;
    bullet.marker = [];
    return;
  }
  bullet.marker = refs.map((ref) => ref.toLowerCase());
  bullet.text = before.trimEnd();
}

function parseBullets(sectionLines) {
  const bullets = [];
  let section = null;
  let bullet = null;
  for (const line of sectionLines) {
    if (/^####+ /.test(line)) {
      section = null;
      bullet = null;
      continue;
    }
    const subsection = /^### (.+)$/.exec(line);
    if (subsection) {
      section = sectionTitle(subsection[1]);
      bullet = null;
      continue;
    }
    const item = /^- (.*)$/.exec(line);
    if (item) {
      bullet = { section, text: item[1] };
      if (section) bullets.push(bullet);
      continue;
    }
    if (bullet && /^\s+\S/.test(line)) bullet.text += ` ${line.trim()}`;
  }
  for (const entry of bullets) parseMarker(entry);
  return bullets;
}

function matchesDescription(text, description) {
  let body = text
    .replace(/\[(#\d+)\]\([^)]+\)/g, "$1")
    .replace(/\s+\((?:[a-f0-9]{7,40}|\[[a-f0-9]{7,40}\]\([^)]+\))\)$/i, "");
  // changelogen repeats inline issues in its trailing reference list.
  body = body.replace(/\s+\((#\d+(?:, #\d+)*)\)$/, (suffix, refs, offset) => {
    const inline = new Set(body.slice(0, offset).match(/#\d+/g));
    const extra = refs.split(", ").filter((ref) => !inline.has(ref));
    return extra.length ? ` ${extra.join(" ")}` : "";
  });
  return tokens(body) === tokens(description);
}

function bulletMatches(bullet, info) {
  if (!info.titles.has(bullet.section)) return false;
  const heading = /^\*\*([^*]+):\*\*\s*/.exec(bullet.text);
  if (tokens(heading?.[1] ?? "") !== tokens(info.scope)) return false;
  const text = bullet.text.slice(heading?.[0].length ?? 0);
  return matchesDescription(text, info.description);
}

function commitRange(root, prevTag, release) {
  if (!prevTag) return null;
  try {
    git(root, ["check-ref-format", `refs/tags/${prevTag}`]);
    const base = git(root, ["rev-parse", "--verify", `refs/tags/${prevTag}^{commit}`]).trim();
    git(root, ["merge-base", "--is-ancestor", base, `${release}^`]);
    return git(root, ["rev-list", "--reverse", `${base}..${release}^`])
      .split("\n")
      .filter(Boolean);
  } catch {
    return null;
  }
}

function previousVersionTag(root, release) {
  try {
    const tags = git(root, ["tag", "--merged", `${release}^`, "--list", "v*"])
      .split("\n")
      .map((tag) => tag.trim())
      .filter((tag) => VERSION_TAG.test(tag));
    let best = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const tag of tags) {
      const distance = Number(git(root, ["rev-list", "--count", `${tag}..${release}^`]).trim());
      if (distance < bestDistance) {
        best = tag;
        bestDistance = distance;
      }
    }
    return best;
  } catch {
    return null;
  }
}

function commitSubject(root, rev) {
  return git(root, ["show", "-s", "--format=%s", rev]).trimEnd();
}

export function checkChangelogCoverage({ root, release, version, prevTag, changelogTypes }) {
  const changelog = git(root, ["show", `${release}:CHANGELOG.md`]);
  const section = releaseSection(changelog, version);
  if (!section) return [`RLS-3: CHANGELOG has no section for v${version}`];
  const bullets = parseBullets(section);
  const range = commitRange(root, prevTag, release);
  if (!range) return ["RLS-3: invalid or missing previous tag or release range"];

  const manualTitles = (changelogTypes.manualSections ?? []).map(sectionTitle);
  const visible = new Map();
  for (const rev of range) {
    const subject = commitSubject(root, rev);
    const parsed = parseSubject(subject);
    if (!parsed || parsed.type === "revert") continue;
    const typeInfo = changelogTypes.types[parsed.type];
    if (!typeInfo?.visible) continue;
    const titles = new Set([sectionTitle(typeInfo.section), ...manualTitles]);
    if (parsed.type === "feat") {
      titles.add("Features");
      titles.add("Enhancements");
    }
    visible.set(rev, { rev, subject, ...parsed, titles });
  }

  const violations = [];
  const consumed = new Map();
  const usedBullets = new Set();
  const consume = (rev) => {
    const count = (consumed.get(rev) ?? 0) + 1;
    consumed.set(rev, count);
    if (count === 2) {
      violations.push(`RLS-3: commit ${rev} is referenced more than once in CHANGELOG.md`);
    }
  };

  for (const bullet of bullets) {
    if (!bullet.marker && !bullet.markerError) continue;
    usedBullets.add(bullet);
    if (bullet.markerError) {
      violations.push(`RLS-3: ${bullet.markerError}`);
      continue;
    }
    for (const ref of bullet.marker) {
      if (!visible.has(ref)) {
        violations.push(
          `RLS-3: commit ${ref} in commits marker is not a visible commit in this release range`,
        );
        continue;
      }
      consume(ref);
    }
  }

  // Prefer explicit markers; auto-generated lines cover the remaining commits.
  for (const info of visible.values()) {
    if ((consumed.get(info.rev) ?? 0) > 0) continue;
    const bullet = bullets.find(
      (entry) =>
        !usedBullets.has(entry) &&
        !entry.marker &&
        !entry.markerError &&
        bulletMatches(entry, info),
    );
    if (bullet) {
      usedBullets.add(bullet);
      consumed.set(info.rev, 1);
    } else {
      violations.push(
        `RLS-3: commit ${info.rev} has no matching changelog entry (${info.subject})`,
      );
    }
  }
  return violations;
}

function inconclusive(reason) {
  return { code: 3, message: `RLS-4-INCONCLUSIVE: ${reason}` };
}

function isSemVer(value) {
  if (typeof value !== "string") return false;
  const match =
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      value,
    );
  if (!match) return false;
  return !match[1]?.split(".").some((id) => /^0\d+$/.test(id));
}

export function validateOutdatedJson(value, status) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return inconclusive("expected outdated JSON keyed by package name");
  }
  const entries = Object.entries(value);
  if (status !== undefined && status !== (entries.length ? 1 : 0)) {
    return inconclusive(`outdated exit ${status} conflicts with ${entries.length} entries`);
  }
  const violations = [];
  const notices = [];
  for (const [name, item] of entries) {
    const { current, wanted, latest } = item ?? {};
    if (!name.trim() || ![current, wanted, latest].every(isSemVer)) {
      return inconclusive("invalid outdated name/current/wanted/latest");
    }
    if (current !== wanted) {
      violations.push(`RLS-4: current!=wanted: ${name} ${current} -> ${wanted}`);
    } else if (latest !== wanted) {
      notices.push(`RLS-4: latest outside range: ${name} ${wanted} -> ${latest}`);
    }
  }
  return {
    code: violations.length ? 1 : 0,
    message: [...violations, ...notices].join("\n"),
  };
}

export function preflight(root = ROOT, whitelist, strict = false) {
  if (!whitelist) {
    whitelist = JSON.parse(git(root, ["show", "HEAD:agent/release-whitelist.json"]));
  }
  const allowed = strict ? whitelist.releaseCommit : whitelist.preflightAllowed;
  const errors = [];
  const status = git(root, ["status", "--porcelain=v1", "--no-renames", "-z", "-uall"]);
  for (const line of status.split("\0")) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2);
    const file = line.slice(3);
    if (code === "??") {
      errors.push(`RLS-0: untracked file must be committed or removed before release: ${file}`);
      continue;
    }
    if (!exactOrDirectory(allowed, file)) {
      errors.push(`RLS-0: change outside the release candidate set: ${file}`);
    }
  }
  return errors;
}

function checkTagAndRelease(root, options, policySha) {
  const errors = [];
  let release;
  if (options.tag) {
    let kind;
    try {
      kind = git(root, ["cat-file", "-t", options.tag]).trim();
    } catch {
      errors.push(`RLS-1: release tag not found: ${options.tag}`);
      return { errors, release: null, version: null };
    }
    if (kind !== "tag") {
      errors.push(`RLS-1: release tag must be annotated: ${options.tag}`);
      return { errors, release: null, version: null };
    }
    release = git(root, ["rev-parse", `${options.tag}^{}`]).trim();
    if (release !== policySha) {
      errors.push(`RLS-1: release tag does not point at HEAD: ${options.tag}`);
    }
  } else {
    release = git(root, ["rev-parse", `${options.commit}^{}`]).trim();
  }
  const version = JSON.parse(git(root, ["show", `${release}:package.json`])).version;
  if (options.tag && `v${version}` !== options.tag) {
    errors.push(`RLS-1: tag/version mismatch: ${options.tag} vs v${version}`);
  }
  const subject = git(root, ["show", "-s", "--format=%s", release]).trimEnd();
  if (subject !== `chore(publish): release v${version}`) {
    errors.push(
      `RLS-1: release commit subject must be chore(publish): release v... (got ${subject})`,
    );
  }
  return { errors, release, version };
}

function checkReleaseFiles(root, release, whitelist) {
  const errors = [];
  const files = git(root, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "--no-renames",
    "-z",
    "-r",
    `${release}^`,
    release,
  ])
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    if (!exactOrDirectory(whitelist.releaseCommit, file)) {
      errors.push(`RLS-2: release commit touches non-release path: ${file}`);
    }
  }
  return errors;
}

export function checkSubmodules(root, release, whitelist, gitQuery = git, spawn = spawnSync) {
  if (!Array.isArray(whitelist?.submodules) || !whitelist.submodules.length) {
    return ["RLS-5-INCONCLUSIVE: missing submodule policy"];
  }
  const errors = [];
  for (const submodule of whitelist.submodules) {
    try {
      const entry = gitQuery(root, ["ls-tree", "-z", release, "--", submodule]);
      const match = /^160000 commit ([a-f0-9]{40}(?:[a-f0-9]{24})?)\t([^\0]+)\0$/.exec(entry);
      if (!match || match[2] !== submodule) {
        errors.push(`RLS-5: expected gitlink at ${submodule}`);
        continue;
      }
      const sha = match[1];
      const cwd = path.join(root, submodule);
      if (gitQuery(cwd, ["rev-parse", "--show-prefix"]).trim()) {
        throw new Error("submodule checkout missing");
      }
      const head = gitQuery(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
      if (!/^[a-f0-9]+$/.test(head) || head.length !== sha.length) {
        throw new Error("invalid HEAD");
      }
      if (sha !== head) {
        errors.push(`RLS-5: submodule ${submodule} pin ${sha} != HEAD ${head}`);
        continue;
      }
      if (
        gitQuery(cwd, [
          "--no-optional-locks",
          "status",
          "--porcelain=v1",
          "-uall",
          "--ignore-submodules=none",
        ])
      ) {
        errors.push(`RLS-5: dirty submodule ${submodule}`);
        continue;
      }
      const url = gitQuery(root, [
        "config",
        "--blob",
        `${release}:.gitmodules`,
        "--get",
        `submodule.${submodule}.url`,
      ]).trim();
      if (!url.startsWith("https://")) throw new Error("missing HTTPS remote");
      const refs = gitQuery(cwd, ["ls-remote", "--heads", "--tags", "--", url]);
      const tips = refs.split(/\r?\n/).flatMap((line) => {
        const ref = /^([a-f0-9]{40}(?:[a-f0-9]{24})?)\trefs\/(?:heads|tags)\/\S+$/.exec(line);
        return ref ? [ref[1]] : [];
      });
      // A moved branch tip alone cannot disprove reachability.
      if (
        !tips.includes(sha) &&
        !tips.some((tip) => {
          try {
            gitQuery(cwd, ["--no-lazy-fetch", "merge-base", "--is-ancestor", sha, tip]);
            return true;
          } catch {
            return false;
          }
        })
      ) {
        throw new Error("remote reachability unproven");
      }
    } catch (error) {
      errors.push(
        `RLS-5-INCONCLUSIVE: cannot verify submodule ${submodule}: ${error?.message ?? error}`,
      );
    }
  }
  if (errors.length) return errors;
  try {
    const result = spawn(process.execPath, ["scripts/verifyIntegrations.mjs"], {
      cwd: root,
      encoding: "utf8",
      timeout: 120000,
    });
    const { status, stdout, stderr } = result;
    if (!result.error && !result.signal) {
      if (
        status === 0 &&
        !stderr &&
        /\[verify:integrations\] OK \([1-9]\d* checks\)\.$/.test(stdout.trimEnd())
      ) {
        return [];
      }
      if (status === 1 && /\[verify:integrations\] \d+ failure\(s\);/.test(stderr)) {
        const failure = stderr.split(/\r?\n/).find(
          (line) =>
            /^  FAIL  /.test(line) &&
            /digest mismatch|does not match|differs from|!=/.test(line),
        );
        if (failure) return [`RLS-5: ${failure.trim()}`];
      }
    }
  } catch {
    // A verifier launch failure provides no evidence of an artifact mismatch.
  }
  return ["RLS-5-INCONCLUSIVE: verify:integrations did not confirm artifact hashes"];
}

function dependencyDrift(root, policySha) {
  const inputs = [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".pnpmfile.cjs",
    "pnpmfile.cjs",
    ".pnpmfile.mjs",
    "pnpmfile.mjs",
  ];
  const entries = git(root, ["ls-tree", "-z", policySha, "--", ...inputs]);
  const expected = new Map();
  for (const entry of entries.split("\0").filter(Boolean)) {
    const [metadata, file] = entry.split("\t");
    const [mode, , oid] = metadata.split(" ");
    if (!mode.startsWith("100")) return file;
    expected.set(file, oid);
  }
  for (const file of inputs) {
    const stat = lstatSync(path.join(root, file), { throwIfNoEntry: false });
    if (!stat && !expected.has(file)) continue;
    if (!stat?.isFile() || !expected.has(file)) return file;
    const oid = git(root, ["hash-object", "--no-filters", "--", file]).trim();
    if (oid !== expected.get(file)) return file;
  }
  return null;
}

export function runDeps(root, spawn = spawnSync, policySha) {
  try {
    // Only standalone fixture calls omit the pinned policy commit.
    const read = (file) =>
      policySha === undefined
        ? readJson(path.join(root, file))
        : JSON.parse(git(root, ["show", `${policySha}:${file}`]));
    const config = read("agent/release-config.json");
    const { packageManager } = read("package.json");
    if (
      config.pnpmVersion !== "10.24.0" ||
      packageManager !== `pnpm@${config.pnpmVersion}`
    ) {
      return inconclusive("release config and packageManager must pin pnpm@10.24.0");
    }
    if (
      typeof config.registry !== "string" ||
      !config.registry ||
      config.timeoutMs !== 120000 ||
      config.retries !== 0
    ) {
      return inconclusive("invalid release registry, timeout or retries");
    }
    if (policySha !== undefined) {
      const drift = dependencyDrift(root, policySha);
      if (drift) return inconclusive(`dependency input differs from release: ${drift}`);
    }
    const fixed = {
      npm_config_registry: config.registry,
      npm_config_fetch_retries: String(config.retries),
      npm_config_fetch_timeout: String(config.timeoutMs),
    };
    // Windows keeps the first case-insensitive match when spawning a child.
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (Object.hasOwn(fixed, key.toLowerCase())) delete env[key];
    }
    Object.assign(env, fixed);
    function pnpm(args) {
      const result = spawn("pnpm", args, {
        cwd: root,
        encoding: "utf8",
        timeout: config.timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
      if (result.error) throw result.error;
      if (result.signal || result.stderr) {
        throw new Error(`pnpm ${args[0]} interrupted or wrote to stderr`);
      }
      return result;
    }
    const version = pnpm(["--version"]);
    if (version.status !== 0 || version.stdout.trim() !== config.pnpmVersion) {
      return inconclusive(`expected pnpm ${config.pnpmVersion}`);
    }
    const result = pnpm(["outdated", "--format", "json"]);
    return validateOutdatedJson(JSON.parse(result.stdout), result.status);
  } catch (error) {
    return inconclusive(error?.message ?? String(error));
  }
}

function evaluate(root, options, whitelist, changelogTypes, policySha, spawn) {
  if (options.preflight) {
    const errors = preflight(root, whitelist, Boolean(options.strict));
    return errors.length ? fail(1, errors) : { code: 0 };
  }

  const tagResult = checkTagAndRelease(root, options, policySha);
  if (tagResult.errors.length) return fail(1, tagResult.errors);
  const { release, version } = tagResult;
  const errors = [];

  const fileErrors = checkReleaseFiles(root, release, whitelist);
  if (fileErrors.length) return fail(1, fileErrors);

  const configText = git(root, ["show", `${release}:changelog.config.mjs`]);
  if (sha256(configText) !== changelogTypes.configSha256) {
    return fail(3, [
      "RLS-3-INCONCLUSIVE: changelog config changed; re-freeze agent/changelog-types.json",
    ]);
  }
  const prevTag =
    (options.prevTag === "auto" ? undefined : options.prevTag) ??
    previousVersionTag(root, release);
  errors.push(
    ...checkChangelogCoverage({
      root,
      release,
      version,
      prevTag,
      changelogTypes,
    }),
  );

  if (options.deps) {
    const depsResult = runDeps(root, spawn, policySha);
    if (depsResult.code !== 0) {
      return fail(depsResult.code, [depsResult.message]);
    }
  }
  if (options.submodules) {
    const submoduleErrors = checkSubmodules(root, release, whitelist);
    if (submoduleErrors.some((error) => error.includes("INCONCLUSIVE"))) {
      return fail(3, submoduleErrors);
    }
    errors.push(...submoduleErrors);
  }
  return errors.length ? fail(1, errors) : { code: 0 };
}

export function checkReleaseMaterials(options = {}, spawn = spawnSync) {
  const root = options.root ?? ROOT;
  if (options.commit && options.deps) {
    return fail(2, ["RLS-ARGS: --deps requires --tag; --commit is object-only"]);
  }
  if (options.strict && !options.preflight) {
    return fail(2, ["RLS-ARGS: --strict requires --preflight"]);
  }
  if (
    [options.preflight, options.tag, options.commit].filter(Boolean).length !== 1 ||
    (options.preflight && options.prevTag) ||
    (!options.tag && (options.deps || options.submodules))
  ) {
    return fail(2, ["RLS-ARGS: select one compatible release mode"]);
  }
  let policySha;
  try {
    policySha = git(root, ["rev-parse", "HEAD"]).trim();
    const policy = (name) =>
      JSON.parse(git(root, ["show", `${policySha}:agent/${name}.json`]));
    const whitelist = policy("release-whitelist");
    const changelogTypes = policy("changelog-types");
    return { ...evaluate(root, options, whitelist, changelogTypes, policySha, spawn), policySha };
  } catch (error) {
    return {
      ...fail(3, [`RLS-INCONCLUSIVE: ${error?.message ?? error}`]),
      policySha,
    };
  }
}

export function main(argv = process.argv.slice(2)) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) {
    process.stdout.write(
      "Usage: node scripts/checkReleaseMaterials.mjs --preflight [--strict]\n" +
        "       node scripts/checkReleaseMaterials.mjs --tag <tag> [--deps] [--submodules]\n" +
        "       node scripts/checkReleaseMaterials.mjs --commit <sha> [--prev-tag <tag>]\n" +
        "       [--root <dir>] [--json]\n",
    );
    return 0;
  }
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const takesValue = ["--root", "--tag", "--commit", "--prev-tag"].includes(flag);
    if (
      seen.has(flag) ||
      (!takesValue && !["--preflight", "--strict", "--deps", "--submodules", "--json"].includes(flag)) ||
      (takesValue && (!argv[++index] || argv[index].startsWith("-")))
    ) {
      process.stderr.write(`RLS-ARGS: invalid or repeated option ${flag}\n`);
      return 2;
    }
    seen.add(flag);
  }
  const option = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const root = option("--root") ? path.resolve(option("--root")) : ROOT;
  const result = checkReleaseMaterials({
    root,
    tag: option("--tag"),
    commit: option("--commit"),
    prevTag: option("--prev-tag"),
    preflight: argv.includes("--preflight"),
    strict: argv.includes("--strict"),
    deps: argv.includes("--deps"),
    submodules: argv.includes("--submodules"),
  });
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.code === 2) process.stderr.write(`${result.errors.join("\n")}\n`);
  } else if (result.code !== 0) {
    for (const error of result.errors ?? [result.message]) process.stderr.write(`${error}\n`);
  } else {
    process.stdout.write("check:release passed\n");
  }
  return result.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
