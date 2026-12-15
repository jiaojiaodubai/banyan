import { assert } from "chai";
import { getPref, setPref } from "../src/utils/prefs";
import { revokeTrustedOrigin } from "../src/modules/server/trustedOrigins";

type BodyDataFn = (this: unknown) => void;

type ResponseRecord = { status: number; body?: string };

type PatchedPrototype = {
  _bodyData: BodyDataFn;
  __banyanOriginalBodyData__?: BodyDataFn;
};

function getPatchedPrototype(): PatchedPrototype {
  const RequestHandler = (
    Zotero.Server as unknown as {
      RequestHandler: { prototype: PatchedPrototype };
    }
  ).RequestHandler;
  return RequestHandler.prototype;
}

type BodyDataHarness = {
  thisShape: Record<string, unknown>;
  responses: ResponseRecord[];
  finished: string[];
  thrown: unknown;
};

/**
 * Call the patched `_bodyData` with a fake request-handler `this`.
 *
 * A blocked body returns before the host's own reader; an allowed body reaches
 * it and throws here because the fake handler has no request stream. The test
 * only distinguishes "blocked with 413" from "fell through to the host".
 */
function callBodyData(thisShape: Record<string, unknown>): BodyDataHarness {
  const responses: ResponseRecord[] = [];
  const finished: string[] = [];
  const handler = {
    _generateResponse(
      status: number,
      _contentTypeOrHeaders?: unknown,
      body?: string,
    ): string {
      responses.push({ status, body });
      return body ?? "";
    },
    _requestFinished(responseBody: string): void {
      finished.push(responseBody);
    },
    ...thisShape,
  };
  let thrown: unknown;
  try {
    getPatchedPrototype()._bodyData.call(handler);
  } catch (error) {
    thrown = error;
  }
  return { thisShape: handler, responses, finished, thrown };
}

const MIB = 1024 * 1024;

describe("server request body limit", function () {
  let previousTrustedOrigins: string;

  before(function () {
    previousTrustedOrigins = getPref("serverTrustedOrigins");
    const prototype = getPatchedPrototype();
    assert.isFunction(
      prototype.__banyanOriginalBodyData__,
      "the plugin must patch Zotero's request handler",
    );
  });

  after(function () {
    setPref("serverTrustedOrigins", previousTrustedOrigins);
  });

  it("rejects an oversized body from an untrusted origin before reading it", function () {
    const harness = callBodyData({
      pathname: "/banyan/refresh",
      bodyLength: MIB,
      headers: {
        origin: "https://evil.example",
        "zotero-allowed-request": "1",
        "x-banyan-client": "Banyan for Word VBA",
      },
    });

    assert.isUndefined(harness.thrown, "the body must not reach the host");
    assert.lengthOf(harness.finished, 1);
    assert.equal(harness.responses.length, 1);
    assert.equal(harness.responses[0].status, 413);
  });

  it("lets a small unpaired request reach the pairing path", function () {
    const harness = callBodyData({
      pathname: "/banyan/refresh",
      bodyLength: 1024,
      headers: {
        origin: "https://evil.example",
        "zotero-allowed-request": "1",
        "x-banyan-client": "Banyan for Word VBA",
      },
    });

    assert.isEmpty(harness.responses, "a small request must not be 413");
    assert.isDefined(
      harness.thrown,
      "control flow reached the host reader (no stream on the fake handler)",
    );
  });

  it("keeps the 20 MB limit for a native client", function () {
    const harness = callBodyData({
      pathname: "/banyan/refresh",
      bodyLength: MIB,
      headers: {
        "zotero-allowed-request": "1",
        "x-banyan-client": "Banyan for Word VBA",
      },
    });

    assert.isEmpty(harness.responses, "a native client may send a large body");
    assert.isDefined(harness.thrown);
  });

  it("requires a separate grant for large Agent requests and restores the cap on removal", function () {
    const previous = getPref("serverTrustedNativeClients");
    const request = (headers: Record<string, string> = {}) =>
      callBodyData({
        pathname: "/banyan/refresh",
        bodyLength: MIB,
        headers: {
          "zotero-allowed-request": "1",
          "x-banyan-client": "Banyan for Agent",
          ...headers,
        },
      });
    try {
      setPref("serverTrustedNativeClients", "[]");
      assert.equal(request().responses[0].status, 413);
      assert.equal(
        request({ "x-banyan-client": "Banyan for WPS!" }).responses[0].status,
        413,
      );
      setPref("serverTrustedNativeClients", '["Banyan for Agent"]');
      assert.isEmpty(request().responses);
      assert.equal(
        request({ origin: "https://unpaired.example" }).responses[0].status,
        413,
      );
      assert.equal(request({ origin: "" }).responses[0].status, 413);
      setPref("serverTrustedNativeClients", "[]");
      assert.equal(request().responses[0].status, 413);
    } finally {
      setPref("serverTrustedNativeClients", previous);
    }
  });

  it("keeps the 20 MB limit for a trusted origin", function () {
    setPref(
      "serverTrustedOrigins",
      JSON.stringify([
        {
          origin: "https://trusted.example",
          clientName: "Test client",
          grantedAt: Date.now(),
          lastSeenAt: Date.now(),
        },
      ]),
    );
    try {
      const harness = callBodyData({
        pathname: "/banyan/refresh",
        bodyLength: MIB,
        headers: {
          origin: "https://trusted.example",
          "zotero-allowed-request": "1",
          "x-banyan-client": "Test client",
        },
      });

      assert.isEmpty(
        harness.responses,
        "a trusted origin may send a large body",
      );
      assert.isDefined(harness.thrown);
      revokeTrustedOrigin("https://trusted.example");
      const afterRevocation = callBodyData({
        pathname: "/banyan/refresh",
        bodyLength: MIB,
        headers: {
          origin: "https://trusted.example",
          "zotero-allowed-request": "1",
          "x-banyan-client": "Test client",
        },
      });
      assert.equal(afterRevocation.responses[0].status, 413);
    } finally {
      setPref("serverTrustedOrigins", previousTrustedOrigins);
    }
  });

  it("keeps the 20 MB limit for the built-in WPS file:// client", function () {
    const harness = callBodyData({
      pathname: "/banyan/refresh",
      bodyLength: MIB,
      headers: {
        origin: "file://",
        "zotero-allowed-request": "1",
        "x-banyan-client": "Banyan for WPS",
      },
    });
    assert.isEmpty(
      harness.responses,
      "the built-in WPS file:// client may send a large body",
    );
    assert.isDefined(harness.thrown);
  });

  it("keeps the small limit for forged, opaque-origin, or malformed WPS file requests", function () {
    const cases: Array<[string, Record<string, string>]> = [
      [
        "file:// with another built-in client name",
        {
          origin: "file://",
          "zotero-allowed-request": "1",
          "x-banyan-client": "Banyan for Word VBA",
        },
      ],
      [
        "file:// with the sanitized display name",
        {
          origin: "file://",
          "zotero-allowed-request": "1",
          "x-banyan-client": "Banyan for WPS!",
        },
      ],
      [
        "Origin: null with the WPS client name",
        {
          origin: "null",
          "zotero-allowed-request": "1",
          "x-banyan-client": "Banyan for WPS",
        },
      ],
      [
        "untrusted browser origin with the WPS client name",
        {
          origin: "https://evil.example",
          "zotero-allowed-request": "1",
          "x-banyan-client": "Banyan for WPS",
        },
      ],
      [
        "file:// WPS without Zotero-Allowed-Request",
        {
          origin: "file://",
          "x-banyan-client": "Banyan for WPS",
        },
      ],
      [
        "file:// without X-Banyan-Client",
        {
          origin: "file://",
          "zotero-allowed-request": "1",
        },
      ],
    ];
    for (const [label, headers] of cases) {
      const harness = callBodyData({
        pathname: "/banyan/refresh",
        bodyLength: MIB,
        headers,
      });
      assert.equal(
        harness.responses[0]?.status,
        413,
        `${label} must stay on the 256 KiB limit`,
      );
      assert.isUndefined(harness.thrown);
    }
  });
});
