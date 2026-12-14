#!/usr/bin/env node
/**
 * Clean-profile WPS offline-origin authentication check.
 *
 * The WPS live suite runs against the Vite dev page on 127.0.0.1:3889 with a
 * dev Zotero profile that already trusts that origin, and it hides the
 * installed offline add-in. This script covers the missing half: a brand-new
 * Zotero profile (`serverTrustedOrigins` empty) serving the production XPI,
 * probed over real HTTP with the headers the installed WPS client sends from
 * its offline `file://` page (`Origin: file://`, exact `Banyan for WPS`).
 *
 * It needs Zotero (no WPS, no Word) and a built XPI, so it can run in CI next
 * to `pnpm test:prod` as well as on the Windows release machine. It does not
 * drive the WPS UI; the real offline page click stays a release-machine manual
 * check (see docs/maintenance/RELEASE.md).
 *
 * Isolation: the child Zotero gets a throwaway HOME/USERPROFILE/APPDATA/
 * LOCALAPPDATA so the plugin's startup `integrations:sync` sees no installed
 * WPS/Word front-ends (`skipped-absent`) and never rewrites the real
 * `%APPDATA%\kingsoft\wps\jsaddons` or Word startup folder. The script also
 * snapshots those real directories before/after and asserts the startup sync
 * logged `skipped-absent`.
 *
 * Usage: node scripts/verifyWpsOfflineAuth.mjs
 * Env:
 *   ZOTERO_PLUGIN_ZOTERO_BIN_PATH  Zotero executable (or .env)
 *   BANYAN_PROD_XPI                XPI to test (default .scaffold/build/banyan.xpi)
 *   BANYAN_WPS_OFFLINE_ORIGIN      origin the offline page sends (default "file://")
 *   BANYAN_WPS_AUTH_TIMEOUT_MS     startup timeout (default 150000)
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { config as loadDotenv } from "dotenv";
import { checkProductionPackage } from "./checkProductionPackage.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dotenv = loadDotenv({ path: path.join(root, ".env"), quiet: true });
if (dotenv.error && dotenv.error.code !== "ENOENT") throw dotenv.error;
const { config } = JSON.parse(
  await readFile(path.join(root, "package.json"), "utf8"),
);
const { addonID, addonRef } = config;
const xpi = path.resolve(
  process.env.BANYAN_PROD_XPI ||
    path.join(root, ".scaffold/build", `${addonRef}.xpi`),
);
const binary = process.env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH;
const timeout = Number(process.env.BANYAN_WPS_AUTH_TIMEOUT_MS || 150000);
const logPath = path.join(root, ".scaffold", "wps-offline-auth.log");
const execFileAsync = promisify(execFile);

const WPS_CLIENT = "Banyan for WPS";
const OFFLINE_ORIGIN = process.env.BANYAN_WPS_OFFLINE_ORIGIN ?? "file://";

if (!binary)
  throw new Error("Set ZOTERO_PLUGIN_ZOTERO_BIN_PATH to the Zotero executable");
if (!Number.isSafeInteger(timeout) || timeout <= 0)
  throw new Error("BANYAN_WPS_AUTH_TIMEOUT_MS must be a positive integer");

const checks = [];
function check(name, run) {
  checks.push({ name, run });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error("Could not allocate a free port"));
      });
    });
  });
}

function request(port, { method = "POST", pathname, headers = {}, body = "" }) {
  return new Promise((resolve, reject) => {
    const payload = body ?? "";
    const requestHeaders = { ...headers };
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      requestHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers: requestHeaders,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, text }),
        );
      },
    );
    req.setTimeout(15000, () =>
      req.destroy(new Error(`HTTP timeout: ${method} ${pathname}`)),
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitForServer(port, deadline, isInterrupted = () => false) {
  let lastError;
  while (Date.now() < deadline) {
    if (isInterrupted()) throw new Error("Interrupted while waiting for Zotero");
    try {
      const response = await request(port, {
        pathname: "/banyan/hello",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (response.status === 200) return response;
      lastError = new Error(`/banyan/hello returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(500);
  }
  throw new Error(
    `Banyan server did not answer on 127.0.0.1:${port}: ${lastError?.message ?? "timeout"}`,
  );
}

async function terminate(child, profile) {
  if (!child.pid) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    return;
  }
  const command =
    "Get-CimInstance Win32_Process -Filter \"Name = 'zotero.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:BANYAN_AUTH_PROFILE) } | Select-Object -ExpandProperty ProcessId | ConvertTo-Json -Compress";
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { env: { ...process.env, BANYAN_AUTH_PROFILE: profile } },
  );
  const found = stdout.trim() ? JSON.parse(stdout) : [];
  const pids = new Set(Array.isArray(found) ? found : [found]);
  if (child.exitCode === null && child.signalCode === null) pids.add(child.pid);
  for (const pid of pids) {
    try {
      await execFileAsync("taskkill.exe", ["/PID", String(pid), "/T", "/F"]);
    } catch (error) {
      if (error.code !== 128) throw error;
    }
  }
}

function buildHeaders(extra = {}) {
  return {
    "Content-Type": "application/json",
    "Zotero-Allowed-Request": "1",
    "X-Banyan-Client": WPS_CLIENT,
    ...extra,
  };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// --- checks ---------------------------------------------------------------

let port = 0;

check("CORS preflight allows the offline WPS file origin without a token header", async () => {
  const response = await request(port, {
    method: "OPTIONS",
    pathname: "/banyan/style/list",
    headers: {
      Origin: OFFLINE_ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers":
        "content-type,zotero-allowed-request,x-banyan-client",
    },
  });
  assert(
    response.status === 200,
    `expected 200 for OPTIONS, got ${response.status}`,
  );
  const allowOrigin = String(
    response.headers["access-control-allow-origin"] ?? "",
  );
  assert(
    allowOrigin === OFFLINE_ORIGIN || allowOrigin === "*",
    `Access-Control-Allow-Origin ${JSON.stringify(allowOrigin)} does not allow ${JSON.stringify(OFFLINE_ORIGIN)}`,
  );
  const allowHeaders = String(
    response.headers["access-control-allow-headers"] ?? "",
  ).toLowerCase();
  for (const header of [
    "content-type",
    "zotero-allowed-request",
    "x-banyan-client",
  ]) {
    assert(
      allowHeaders.includes(header),
      `Access-Control-Allow-Headers does not include ${header}: ${allowHeaders}`,
    );
  }
  assert(
    !allowHeaders.includes("x-banyan-token"),
    `CORS preflight must not advertise a token header: ${allowHeaders}`,
  );
});

check("offline WPS request with Origin: file:// reaches an authenticated route", async () => {
  const response = await request(port, {
    pathname: "/banyan/style/list",
    headers: buildHeaders({ Origin: OFFLINE_ORIGIN }),
    body: "{}",
  });
  assert(
    response.status === 200,
    `expected 200, got ${response.status}: ${response.text}`,
  );
  const payload = parseJson(response.text);
  assert(payload?.ok === true, `expected ok:true, got ${response.text}`);
  assert(
    Array.isArray(payload.data),
    `expected style/list data array, got ${response.text}`,
  );
});

check("Origin: null and other opaque origins are rejected", async () => {
  const opaque = await request(port, {
    pathname: "/banyan/style/list",
    headers: buildHeaders({ Origin: "null" }),
    body: "{}",
  });
  assert(
    opaque.status === 403,
    `Origin: null: expected 403, got ${opaque.status}: ${opaque.text}`,
  );
  assert(
    /Origin: null/i.test(opaque.text),
    `Origin: null: expected explicit rejection, got ${opaque.text}`,
  );
  const other = await request(port, {
    pathname: "/banyan/style/list",
    headers: buildHeaders({ Origin: "wps://unpaired" }),
    body: "{}",
  });
  assert(
    other.status === 403,
    `wps://unpaired: expected 403, got ${other.status}: ${other.text}`,
  );
  assert(
    /not pairable/i.test(other.text),
    `wps://unpaired: expected non-pairable rejection, got ${other.text}`,
  );
});

check("file:// does not authorize other client names or forged WPS names", async () => {
  for (const client of [
    "Banyan for Word VBA",
    "Banyan for Agent",
    "Banyan for WPS!",
    "Banyan for WPS/2",
    "ProbeOrigin",
  ]) {
    const response = await request(port, {
      pathname: "/banyan/style/list",
      headers: {
        "Content-Type": "application/json",
        "Zotero-Allowed-Request": "1",
        "X-Banyan-Client": client,
        Origin: OFFLINE_ORIGIN,
      },
      body: "{}",
    });
    assert(
      response.status === 403,
      `${client}: expected 403, got ${response.status}: ${response.text}`,
    );
  }
});

check("missing Zotero-Allowed-Request is rejected for file:// WPS requests", async () => {
  // With an Origin header, Zotero's own request handler may treat the caller
  // as a browser and cancel the response before Banyan's auth runs; without an
  // Origin the request reaches Banyan and gets the explicit 403. Both are
  // rejections and must never reach the endpoint.
  const browserLike = {
    "Content-Type": "application/json",
    "X-Banyan-Client": WPS_CLIENT,
    Origin: OFFLINE_ORIGIN,
  };
  try {
    const response = await request(port, {
      pathname: "/banyan/style/list",
      headers: browserLike,
      body: "{}",
    });
    assert(
      response.status === 403,
      `browser-like request: expected 403 or connection close, got ${response.status}: ${response.text}`,
    );
  } catch (error) {
    assert(
      /socket hang up|ECONNRESET|closed/i.test(String(error?.message ?? error)),
      `browser-like request: expected 403 or connection close, got ${error}`,
    );
  }
  const nativeLike = await request(port, {
    pathname: "/banyan/style/list",
    headers: {
      "Content-Type": "application/json",
      "X-Banyan-Client": WPS_CLIENT,
    },
    body: "{}",
  });
  assert(
    nativeLike.status === 403,
    `native-like request: expected 403, got ${nativeLike.status}: ${nativeLike.text}`,
  );
});

check("missing X-Banyan-Client is rejected for file:// WPS requests", async () => {
  const response = await request(port, {
    pathname: "/banyan/style/list",
    headers: {
      "Content-Type": "application/json",
      "Zotero-Allowed-Request": "1",
      Origin: OFFLINE_ORIGIN,
    },
    body: "{}",
  });
  assert(
    response.status === 403,
    `expected 403, got ${response.status}: ${response.text}`,
  );
});

check("native Word VBA and WPS requests without Origin still reach authenticated routes", async () => {
  for (const client of ["Banyan for Word VBA", WPS_CLIENT]) {
    const response = await request(port, {
      pathname: "/banyan/style/list",
      headers: {
        "Content-Type": "application/json",
        "Zotero-Allowed-Request": "1",
        "X-Banyan-Client": client,
      },
      body: "{}",
    });
    assert(
      response.status === 200,
      `${client} without Origin: expected 200, got ${response.status}: ${response.text}`,
    );
    const payload = parseJson(response.text);
    assert(payload?.ok === true, `${client}: expected ok:true, got ${response.text}`);
    assert(Array.isArray(payload.data), `${client}: expected data array`);
  }
});

check("the built-in WPS file:// request keeps the 20 MiB body allowance", async () => {
  const largeBody = JSON.stringify({ pad: "x".repeat(300 * 1024) });
  const allowed = await request(port, {
    pathname: "/banyan/style/list",
    headers: buildHeaders({ Origin: OFFLINE_ORIGIN }),
    body: largeBody,
  });
  assert(
    allowed.status === 200,
    `built-in WPS with 300 KiB body: expected 200, got ${allowed.status}: ${allowed.text.slice(0, 200)}`,
  );
  for (const [label, headers] of [
    [
      "other client on file://",
      {
        "Content-Type": "application/json",
        "Zotero-Allowed-Request": "1",
        "X-Banyan-Client": "Banyan for Word VBA",
        Origin: OFFLINE_ORIGIN,
      },
    ],
    [
      "Origin: null",
      {
        ...buildHeaders({ Origin: "null" }),
      },
    ],
  ]) {
    const blocked = await request(port, {
      pathname: "/banyan/style/list",
      headers,
      body: largeBody,
    });
    assert(
      blocked.status === 413,
      `${label} with 300 KiB body: expected 413, got ${blocked.status}: ${blocked.text.slice(0, 200)}`,
    );
  }
});

// --- real-install isolation ------------------------------------------------

function realWpsJsaddonsDir() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    return appData ? path.join(appData, "kingsoft", "wps", "jsaddons") : null;
  }
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  if (process.platform === "darwin") {
    return path.join(
      home,
      "Library",
      "Containers",
      "com.kingsoft.wpsoffice.mac",
      "Data",
      ".kingsoft",
      "wps",
      "jsaddons",
    );
  }
  return path.join(home, ".local", "share", "Kingsoft", "wps", "jsaddons");
}

function realWordStartupDir() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    return appData ? path.join(appData, "Microsoft", "Word", "STARTUP") : null;
  }
  if (process.platform === "darwin") {
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
    return path.join(
      home,
      "Library",
      "Group Containers",
      "UBF8T346G9.Office",
      "User Content",
      "Startup",
      "Word",
    );
  }
  return null;
}

async function snapshotDirectory(directory) {
  if (!directory) return { directory: null, exists: false, entries: [] };
  const exists = await stat(directory)
    .then((info) => info.isDirectory())
    .catch(() => false);
  if (!exists) return { directory, exists: false, entries: [] };
  const entries = [];
  async function walk(current, prefix) {
    const children = await readdir(current, { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      const full = path.join(current, child.name);
      const relative = prefix ? `${prefix}/${child.name}` : child.name;
      if (child.isDirectory()) {
        await walk(full, relative);
      } else if (child.isFile()) {
        const info = await stat(full);
        const digest = createHash("sha256")
          .update(await readFile(full))
          .digest("hex");
        entries.push(`${relative}|${info.size}|${info.mtimeMs}|${digest}`);
      }
    }
  }
  await walk(directory, "");
  return { directory, exists: true, entries };
}

function describeSnapshotChange(before, after) {
  if (before.exists !== after.exists) {
    return `existence changed (${before.exists} -> ${after.exists}) at ${after.directory}`;
  }
  const beforeSet = new Set(before.entries);
  const afterSet = new Set(after.entries);
  const added = after.entries.filter((entry) => !beforeSet.has(entry));
  const removed = before.entries.filter((entry) => !afterSet.has(entry));
  return `added=[${added.slice(0, 3).join(", ")}]; removed=[${removed.slice(0, 3).join(", ")}]`;
}

// --- main -----------------------------------------------------------------

async function main() {
  if (!(await readFile(xpi).catch(() => null)))
    throw new Error(`Production XPI not found: ${xpi} (run pnpm build first)`);
  await checkProductionPackage(xpi);

  port = await getFreePort();
  const temp = await mkdtemp(path.join(os.tmpdir(), "banyan-wps-auth-"));
  const profile = path.join(temp, "profile");
  const data = path.join(temp, "data");
  const isolatedHome = path.join(temp, "home");
  const isolatedAppData = path.join(temp, "appdata");
  const isolatedLocalAppData = path.join(temp, "localappdata");
  const tempEnv = path.join(temp, "tmp");
  const installedXpi = path.join(profile, "extensions", `${addonID}.xpi`);
  const hash = async (file) =>
    createHash("sha256").update(await readFile(file)).digest("hex");
  const originalHash = await hash(xpi);
  let child;
  let log;
  let interrupted;

  const stop = async () => {
    const current = child;
    child = undefined;
    if (!current) return;
    await terminate(current, profile).catch(() => {});
    if (current.exitCode === null && current.signalCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5000);
        current.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        current.kill("SIGKILL");
      });
    }
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      interrupted = signal;
      void stop();
    });
  }

  const realWpsBefore = await snapshotDirectory(realWpsJsaddonsDir());
  const realWordBefore = await snapshotDirectory(realWordStartupDir());
  let failed = 0;
  let total = 0;

  try {
    try {
      for (const directory of [
        isolatedHome,
        isolatedAppData,
        isolatedLocalAppData,
        tempEnv,
        path.join(profile, "extensions"),
        path.join(data, "banyan"),
      ]) {
        await mkdir(directory, { recursive: true });
      }
      await mkdir(path.dirname(logPath), { recursive: true });
      log = createWriteStream(logPath, { flags: "w" });
      await copyFile(xpi, installedXpi);
      if ((await hash(installedXpi)) !== originalHash)
        throw new Error("Installed XPI does not match the source XPI");
      await cp(
        path.join(root, "test-prod", "fixtures", "manual-gui-disposable.js"),
        path.join(data, "banyan", "manual-gui-disposable.js"),
      );
      const prefs = {
        "extensions.zotero.httpServer.enabled": true,
        "extensions.zotero.httpServer.port": port,
        "extensions.zotero.httpServer.localAPI.enabled": true,
        "extensions.autoDisableScopes": 0,
        "extensions.update.enabled": false,
        "app.update.enabled": false,
        "extensions.zotero.firstRun.skipFirefoxProfileAccessCheck": true,
        "extensions.zotero.firstRunGuidance": false,
        "extensions.zotero.firstRun2": false,
        "extensions.zotero.sync.autoSync": false,
        "extensions.zotero.automaticScraperUpdates": false,
        "extensions.zoteroWinWordIntegration.skipInstallation": true,
        "extensions.zoteroMacWordIntegration.skipInstallation": true,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": true,
      };
      await writeFile(
        path.join(profile, "user.js"),
        Object.entries(prefs)
          .map(
            ([key, value]) =>
              `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`,
          )
          .join("\n"),
      );

      child = spawn(
        path.normalize(binary),
        [
          "--purgecaches",
          "-no-remote",
          "-profile",
          profile,
          "--dataDir",
          data,
          "-ZoteroDebugText",
        ],
        {
          detached: process.platform !== "win32",
          stdio: ["ignore", "pipe", "pipe"],
          // The plugin's startup `integrations:sync` resolves the WPS/Word
          // install directories from HOME/USERPROFILE/APPDATA/LOCALAPPDATA.
          // Point them at throwaway directories so the probe never sees or
          // rewrites the real installed add-ins.
          env: {
            ...process.env,
            TMPDIR: tempEnv,
            TMP: tempEnv,
            TEMP: tempEnv,
            HOME: isolatedHome,
            USERPROFILE: isolatedHome,
            APPDATA: isolatedAppData,
            LOCALAPPDATA: isolatedLocalAppData,
          },
        },
      );
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
      child.once("error", (error) => {
        process.stderr.write(`Zotero failed to start: ${error.message}\n`);
      });

      const deadline = Date.now() + timeout;
      await waitForServer(port, deadline, () => Boolean(interrupted));
      if (interrupted) throw new Error(`Interrupted by ${interrupted}`);

      for (const item of checks) {
        total += 1;
        try {
          await item.run();
          process.stdout.write(`PASS  ${item.name}\n`);
        } catch (error) {
          failed += 1;
          process.stderr.write(
            `FAIL  ${item.name}: ${error instanceof Error ? error.message : String(error)}\n`,
          );
        }
      }
    } finally {
      await stop().catch(() => {});
      if (log) {
        log.end();
        await finished(log).catch(() => {});
        log = undefined;
      }
    }

    const postChecks = [
      {
        name: "startup sync sees no installed WPS/Word front-ends",
        run: async () => {
          const text = await readFile(logPath, "utf8").catch(() => "");
          const line = text
            .split(/\r?\n/)
            .find((entry) => entry.includes("Front-end sync:"));
          assert(
            line,
            'Zotero log has no "Front-end sync:" line; expected word=skipped-absent wps=skipped-absent',
          );
          assert(
            /word=skipped-absent/.test(line) &&
              /wps=skipped-absent/.test(line),
            `unexpected startup sync in isolated profile: ${line.trim()}`,
          );
        },
      },
      {
        name: "real WPS jsaddons directory is untouched",
        run: async () => {
          const after = await snapshotDirectory(realWpsJsaddonsDir());
          assert(
            JSON.stringify(after) === JSON.stringify(realWpsBefore),
            `real WPS jsaddons changed: ${describeSnapshotChange(realWpsBefore, after)}`,
          );
        },
      },
      {
        name: "real Word startup directory is untouched",
        run: async () => {
          const after = await snapshotDirectory(realWordStartupDir());
          assert(
            JSON.stringify(after) === JSON.stringify(realWordBefore),
            `real Word startup changed: ${describeSnapshotChange(realWordBefore, after)}`,
          );
        },
      },
    ];
    for (const item of postChecks) {
      total += 1;
      try {
        await item.run();
        process.stdout.write(`PASS  ${item.name}\n`);
      } catch (error) {
        failed += 1;
        process.stderr.write(
          `FAIL  ${item.name}: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    }
    if (interrupted) {
      failed += 1;
      process.stderr.write(`FAIL  interrupted by ${interrupted}\n`);
    }
    if (failed > 0) {
      process.stderr.write(
        `\nWPS offline auth check failed: ${failed}/${total} check(s) failed. Log: ${logPath}\n`,
      );
      process.exitCode = 1;
    } else {
      process.stdout.write(
        `\nWPS offline auth check passed: ${total}/${total} check(s).\n`,
      );
    }
  } finally {
    await stop().catch(() => {});
    if (log) {
      log.end();
      await finished(log).catch(() => {});
    }
    await rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 500,
    }).catch(() => {});
  }
}

await main();
