import { assert } from "chai";
import { getPref, setPref } from "../src/utils/prefs";

/**
 * Contract for the installed WPS offline add-in: WPS loads the offline add-in
 * from a `file://` page and its CEF sends `Origin: file://` (not `null`). The
 * exact built-in WPS client is treated as a built-in local client on that local
 * origin. No other client, `Origin: null`, or browser origin gets that
 * exemption.
 */

type JsonEndpoint = new () => {
  init(request: {
    headers: Record<string, string>;
  }): Promise<[number, string, string]>;
};

type EndpointResult = {
  status: number;
  body: Record<string, unknown>;
  raw: string;
};

const STYLE_LIST_PATH = "/banyan/style/list";
const WPS_CLIENT = "Banyan for WPS";
const OFFLINE_ORIGIN = "file://";
const NULL_ORIGIN = "null";
const OTHER_ORIGIN = "wps://unpaired";
const PROMPT_SITE = "https://wps-prompt.example:9443";
const TRUSTED_SITE = "https://writer.example:8443";
const TRUSTED_ORIGINS_PREF = "serverTrustedOrigins";

async function callStyleList(
  headers: Record<string, string>,
): Promise<EndpointResult> {
  const Endpoint = Zotero.Server.Endpoints[
    STYLE_LIST_PATH
  ] as unknown as JsonEndpoint;
  assert.isFunction(Endpoint, `${STYLE_LIST_PATH} endpoint is registered`);
  const [status, , raw] = await new Endpoint().init({ headers });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // Keep the raw body for the failure message.
  }
  return { status, body, raw };
}

function offlineHeaders(
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    "zotero-allowed-request": "1",
    "x-banyan-client": WPS_CLIENT,
    origin: OFFLINE_ORIGIN,
    ...extra,
  };
}

function trustedOrigins(): Array<{ origin: string }> {
  return JSON.parse(getPref(TRUSTED_ORIGINS_PREF)) as Array<{
    origin: string;
  }>;
}

function errorMessage(result: EndpointResult): string {
  const error = result.body.error as { message?: unknown } | undefined;
  return typeof error?.message === "string" ? error.message : result.raw;
}

/** Observe (and answer) the real Gecko pairing prompt for one origin. */
function watchPrompt(site: string, answer: "accept" | "cancel" = "cancel") {
  let prompts = 0;
  const observer: nsIObserver = {
    observe(subject, topic) {
      if (topic !== "domwindowopened") return;
      const win = subject as unknown as Window;
      win.addEventListener(
        "load",
        () => {
          const doc = win.document;
          if (
            doc.documentURI !== "chrome://global/content/commonDialog.xhtml" ||
            !doc.documentElement.textContent?.includes(site)
          )
            return;
          prompts += 1;
          const dialog = doc.querySelector<
            Element & { getButton(key: string): HTMLButtonElement }
          >("dialog")!;
          const button = dialog.getButton(answer);
          function clickWhenReady() {
            if (button.disabled) win.setTimeout(clickWhenReady, 100);
            else button.click();
          }
          win.setTimeout(clickWhenReady, 0);
        },
        { once: true },
      );
    },
  };
  Services.ww.registerNotification(observer);
  return {
    prompts: () => prompts,
    dispose: () => Services.ww.unregisterNotification(observer),
  };
}

describe("WPS offline client authorization", function () {
  let previousOrigins: string;

  beforeEach(function () {
    previousOrigins = getPref(TRUSTED_ORIGINS_PREF);
    setPref(TRUSTED_ORIGINS_PREF, "[]");
  });

  afterEach(function () {
    setPref(TRUSTED_ORIGINS_PREF, previousOrigins);
  });

  it("accepts the exact built-in WPS client from its file:// page without writing trusted origins", async function () {
    const result = await callStyleList(offlineHeaders());
    assert.equal(
      result.status,
      200,
      `expected 200, got ${result.status}: ${result.raw}`,
    );
    assert.isTrue(result.body.ok);
    assert.isArray(result.body.data);
    assert.deepEqual(trustedOrigins(), []);
  });

  it("keeps native no-Origin Word and WPS clients working", async function () {
    for (const client of ["Banyan for Word VBA", WPS_CLIENT]) {
      const result = await callStyleList({
        "zotero-allowed-request": "1",
        "x-banyan-client": client,
      });
      assert.equal(
        result.status,
        200,
        `${client}: expected 200, got ${result.status}: ${result.raw}`,
      );
      assert.isTrue(result.body.ok);
    }
  });

  it("rejects Origin: null and other non-pairable origins for the WPS client", async function () {
    const opaque = await callStyleList(offlineHeaders({ origin: NULL_ORIGIN }));
    assert.equal(
      opaque.status,
      403,
      `Origin: null: expected 403, got ${opaque.status}: ${opaque.raw}`,
    );
    assert.match(errorMessage(opaque), /Origin: null/i);

    const other = await callStyleList(offlineHeaders({ origin: OTHER_ORIGIN }));
    assert.equal(
      other.status,
      403,
      `Origin ${OTHER_ORIGIN}: expected 403, got ${other.status}: ${other.raw}`,
    );
    assert.match(errorMessage(other), /not pairable/i);
    assert.deepEqual(trustedOrigins(), []);
  });

  it("allows file:// only for the exact built-in WPS client", async function () {
    for (const client of [
      "Banyan for Word VBA",
      "Banyan for Agent",
      "Banyan for WPS!",
      "Banyan for WPS/2",
      "OtherIntegration",
    ]) {
      const result = await callStyleList({
        "zotero-allowed-request": "1",
        "x-banyan-client": client,
        origin: OFFLINE_ORIGIN,
      });
      assert.equal(
        result.status,
        403,
        `${client} @ file://: expected 403, got ${result.status}: ${result.raw}`,
      );
    }
    assert.deepEqual(trustedOrigins(), []);
  });

  it("keeps the shared request headers mandatory for the file:// WPS client", async function () {
    const missingAllowed = await callStyleList({
      "x-banyan-client": WPS_CLIENT,
      origin: OFFLINE_ORIGIN,
    });
    assert.equal(missingAllowed.status, 403);

    const missingClient = await callStyleList({
      "zotero-allowed-request": "1",
      origin: OFFLINE_ORIGIN,
    });
    assert.equal(missingClient.status, 403);
  });

  it("still requires pairing for an untrusted browser origin", async function () {
    this.timeout(30_000);
    const watcher = watchPrompt(PROMPT_SITE, "cancel");
    try {
      const result = await callStyleList({
        "zotero-allowed-request": "1",
        "x-banyan-client": WPS_CLIENT,
        origin: PROMPT_SITE,
      });
      assert.equal(result.status, 403);
      assert.equal(watcher.prompts(), 1);
      assert.match(errorMessage(result), /not trusted/i);
      assert.deepEqual(trustedOrigins(), []);
    } finally {
      watcher.dispose();
    }
  });

  it("leaves trusted browser origins working for the WPS client", async function () {
    setPref(
      TRUSTED_ORIGINS_PREF,
      JSON.stringify([
        {
          origin: TRUSTED_SITE,
          clientName: "Test client",
          grantedAt: Date.now(),
          lastSeenAt: Date.now(),
        },
      ]),
    );
    const result = await callStyleList({
      "zotero-allowed-request": "1",
      "x-banyan-client": WPS_CLIENT,
      origin: TRUSTED_SITE,
    });
    assert.equal(
      result.status,
      200,
      `expected 200 for a trusted origin, got ${result.status}: ${result.raw}`,
    );
    assert.deepEqual(
      trustedOrigins().map((entry) => entry.origin),
      [TRUSTED_SITE],
    );
  });
});
