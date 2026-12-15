import { assert } from "chai";
import {
  addTrustedOrigin,
  findTrustedOrigin,
  listTrustedOrigins,
  revokeTrustedOrigin,
} from "../src/modules/server/trustedOrigins";
import { getPref, setPref } from "../src/utils/prefs";

describe("browser integration permissions", function () {
  let saved: string;

  beforeEach(function () {
    saved = getPref("serverTrustedOrigins");
    setPref("serverTrustedOrigins", "[]");
  });

  afterEach(function () {
    setPref("serverTrustedOrigins", saved);
  });

  it("forgets only the selected origin, including duplicate grants", function () {
    const first = "https://writer.example";
    const second = "https://writer.example:8443";
    addTrustedOrigin(first, "Editor");
    const snapshot = listTrustedOrigins();
    addTrustedOrigin(second, "Editor");
    const entries = JSON.parse(getPref("serverTrustedOrigins"));
    setPref("serverTrustedOrigins", JSON.stringify([...entries, entries[0]]));
    assert.deepEqual(listTrustedOrigins(), [first, second]);
    revokeTrustedOrigin(snapshot[0]);
    assert.isUndefined(findTrustedOrigin(first));
    assert.equal(findTrustedOrigin(second)?.clientName, "Editor");
    assert.deepEqual(listTrustedOrigins(), [second]);
  });

  it("rejects malformed saved data and permits pairing again", function () {
    for (const raw of ["{", "null", "{}", '[null,{"origin":123}]']) {
      setPref("serverTrustedOrigins", raw);
      assert.deepEqual(listTrustedOrigins(), []);
    }
    addTrustedOrigin("https://editor.example", "Editor");
    assert.deepEqual(listTrustedOrigins(), ["https://editor.example"]);
  });
});
