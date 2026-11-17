import { assert } from "chai";
import { getPref, setPref } from "../src/utils/prefs";

type JsonEndpoint = new () => {
  init(request: {
    headers: Record<string, string>;
  }): Promise<[number, string, string]>;
};

type EndpointResult = {
  status: number;
  body: { error?: { code?: string; message?: string }; ok?: boolean };
  raw: string;
};

const CONVERT_PATH = "/banyan/convert";
const WPS_CLIENT = "Banyan for WPS";
const ANONYMOUS_CLIENT = "AnonymousIntegration";
const RATE_LIMIT = 80;

async function callConvert(
  headers: Record<string, string>,
): Promise<EndpointResult> {
  const Endpoint = Zotero.Server.Endpoints[
    CONVERT_PATH
  ] as unknown as JsonEndpoint;
  assert.isFunction(Endpoint, `${CONVERT_PATH} endpoint is registered`);
  const [status, , raw] = await new Endpoint().init({ headers });
  let body: EndpointResult["body"] = {};
  try {
    body = JSON.parse(raw) as EndpointResult["body"];
  } catch {
    // Keep raw for the failure message.
  }
  return { status, body, raw };
}

function headersFor(client: string, origin: string): Record<string, string> {
  return {
    "zotero-allowed-request": "1",
    "x-banyan-client": client,
    origin,
  };
}

describe("WPS offline request accounting", function () {
  let previousOrigins: string;

  beforeEach(function () {
    previousOrigins = getPref("serverTrustedOrigins");
    setPref("serverTrustedOrigins", "[]");
  });

  afterEach(function () {
    setPref("serverTrustedOrigins", previousOrigins);
  });

  it("keeps the built-in WPS file:// client out of anonymous origin buckets", async function () {
    this.timeout(30_000);

    // Fill the anonymous file:// bucket; other local files or sandboxed pages
    // must not be able to exhaust the built-in WPS client's allowance.
    for (let index = 0; index < RATE_LIMIT; index += 1) {
      const result = await callConvert(headersFor(ANONYMOUS_CLIENT, "file://"));
      assert.equal(
        result.status,
        403,
        `anonymous file:// request ${index + 1}: expected 403, got ${result.status}: ${result.raw}`,
      );
    }
    const limitedFile = await callConvert(
      headersFor(ANONYMOUS_CLIENT, "file://"),
    );
    assert.equal(
      limitedFile.status,
      429,
      `anonymous file:// bucket should be exhausted: ${limitedFile.raw}`,
    );
    assert.match(limitedFile.body.error?.message ?? "", /Too many Banyan/);

    // The built-in WPS client still reaches the handler (400 because this test
    // sends no payload), using its own client bucket.
    const wps = await callConvert(headersFor(WPS_CLIENT, "file://"));
    assert.equal(
      wps.status,
      400,
      `built-in WPS must not inherit the anonymous file:// limit: ${wps.raw}`,
    );
    assert.equal(wps.body.error?.code, "invalid_params");

    // The null bucket belongs to sandboxed documents; exhausting it must not
    // affect the built-in WPS file:// client either.
    for (let index = 0; index < RATE_LIMIT; index += 1) {
      const result = await callConvert(headersFor(ANONYMOUS_CLIENT, "null"));
      assert.equal(
        result.status,
        403,
        `anonymous null request ${index + 1}: expected 403, got ${result.status}: ${result.raw}`,
      );
    }
    const limitedNull = await callConvert(headersFor(ANONYMOUS_CLIENT, "null"));
    assert.equal(
      limitedNull.status,
      429,
      `anonymous null bucket should be exhausted: ${limitedNull.raw}`,
    );
    const wpsAgain = await callConvert(headersFor(WPS_CLIENT, "file://"));
    assert.equal(
      wpsAgain.status,
      400,
      `built-in WPS must not inherit the anonymous null limit: ${wpsAgain.raw}`,
    );
    assert.equal(wpsAgain.body.error?.code, "invalid_params");
  });
});
