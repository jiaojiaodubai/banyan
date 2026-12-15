import { assert } from "chai";
import { config } from "../package.json";
import {
  isTrustedNativeClient,
  listTrustedNativeClients,
  setNativeClientAccess,
} from "../src/modules/server/nativeClients";
import {
  addTrustedOrigin,
  listTrustedOrigins,
} from "../src/modules/server/trustedOrigins";
import { getPref, setPref } from "../src/utils/prefs";

type StyleListEndpoint = new () => {
  init(request: {
    headers: Record<string, string>;
  }): Promise<[number, string, string]>;
};

// Exercise the registered endpoint and its real, synchronous Gecko prompt.
async function requestAccess(
  name: string,
  answer?: "accept" | "cancel",
  origin?: string,
) {
  const Endpoint = Zotero.Server.Endpoints[
    "/banyan/style/list"
  ] as unknown as StyleListEndpoint;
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
            !doc.documentElement.textContent?.includes(origin ?? name)
          )
            return;
          prompts++;
          const dialog = doc.querySelector<
            Element & {
              getButton(key: string): HTMLButtonElement;
            }
          >("dialog")!;
          const button = dialog.getButton(answer ?? "cancel");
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
  try {
    const [status] = await new Endpoint().init({
      headers: {
        "zotero-allowed-request": "1",
        "x-banyan-client": name,
        ...(origin === undefined ? {} : { origin }),
      },
    });
    assert.equal(prompts, answer ? 1 : 0);
    return status;
  } finally {
    Services.ww.unregisterNotification(observer);
  }
}

async function waitFor(condition: () => boolean, description: string) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function closePreferences(win: Window) {
  win.close();
  // openPreferences reuses the first registered window, even when .closed
  // is already true and the old document is waiting for unload.
  await waitFor(
    () => !Services.wm.getEnumerator("zotero:pref").hasMoreElements(),
    "preferences to leave the window mediator",
  );
}

describe("external connections", function () {
  let origins: string;
  let clients: string;

  beforeEach(function () {
    origins = getPref("serverTrustedOrigins");
    clients = getPref("serverTrustedNativeClients");
    setPref("serverTrustedOrigins", "[]");
    setPref("serverTrustedNativeClients", "[]");
  });

  afterEach(function () {
    setPref("serverTrustedOrigins", origins);
    setPref("serverTrustedNativeClients", clients);
  });

  it("trusts only the two built-ins by default and reads third-party grants from prefs", function () {
    for (const name of ["Banyan for Word VBA", "Banyan for WPS"]) {
      setNativeClientAccess(name, false);
      assert.isTrue(isTrustedNativeClient(name));
    }
    assert.isFalse(isTrustedNativeClient("Banyan for Agent"));
    assert.isFalse(isTrustedNativeClient("Banyan for WPS!"));
    assert.deepEqual(listTrustedNativeClients(), []);
    for (const raw of ["{", "{}", "null", '[false,"","Banyan for WPS"]']) {
      setPref("serverTrustedNativeClients", raw);
      assert.deepEqual(listTrustedNativeClients(), []);
    }
    setNativeClientAccess("Banyan for Agent", true);
    setNativeClientAccess("Other", true);
    setNativeClientAccess("Other", true);
    assert.deepEqual(listTrustedNativeClients(), ["Banyan for Agent", "Other"]);
    setNativeClientAccess("Other", false);
    assert.deepEqual(listTrustedNativeClients(), ["Banyan for Agent"]);
  });

  it("asks before granting native access and keeps website permissions separate", async function () {
    this.timeout(30_000);
    const agent = "Banyan for Agent";
    const other = "Other integration/1.0";
    const site = "https://writer.example:8443";
    assert.equal(await requestAccess("Banyan for Word VBA"), 200);
    assert.equal(await requestAccess("Banyan for WPS"), 200);
    assert.equal(getPref("serverTrustedNativeClients"), "[]");
    assert.equal(await requestAccess("Banyan for WPS!"), 403);
    assert.equal(await requestAccess("Banyan for WPS", undefined, "null"), 403);
    assert.equal(await requestAccess(agent, "accept"), 200);
    assert.equal(await requestAccess(agent), 200);
    assert.equal(await requestAccess(agent, "accept", site), 200);
    assert.equal(await requestAccess(other, undefined, site), 200);
    assert.equal(await requestAccess(other, "accept"), 200);
    assert.deepEqual(listTrustedNativeClients(), [agent, other]);
    setNativeClientAccess(agent, false);
    assert.equal(await requestAccess(agent, "cancel"), 403);
    assert.equal(await requestAccess(agent), 403);
    assert.deepEqual(listTrustedNativeClients(), [other]);
    assert.deepEqual(listTrustedOrigins(), [site]);
  });

  it("shows two columns in the real preferences pane and removes only editable rows", async function () {
    this.timeout(45000);
    const paneID = Zotero.PreferencePanes.pluginPanes.find(
      (pane) => pane.pluginID === config.addonID,
    )?.id;
    if (!paneID) assert.fail("Banyan preference pane is missing");
    const origin = "https://writer.example:8443";
    const agent = "Banyan for Agent";
    let win: Window | null = null;
    const table = () =>
      win?.document.getElementById("banyan-connections-table");
    const rows = () =>
      Array.from(table()?.querySelectorAll<HTMLElement>(".row") ?? []);
    const button = (row: HTMLElement) =>
      row.querySelector<HTMLElement>(".icon-action")!;
    try {
      win = Zotero.Utilities.Internal.openPreferences(paneID);
      if (!win) assert.fail("Preferences did not open");
      await waitFor(() => rows().length === 2, "built-in connections");
      assert.isAbove(table()!.getBoundingClientRect().height, 0);
      assert.isNull(win.document.getElementById("banyan-revoke-origin"));
      assert.include(rows()[0].textContent, "Banyan for Word VBA");
      assert.include(rows()[1].textContent, "Banyan for WPS");
      for (const row of rows()) {
        assert.lengthOf(row.querySelectorAll(".cell"), 2);
        assert.equal(button(row).getAttribute("aria-disabled"), "true");
        assert.isTrue(button(row).hasAttribute("disabled"));
        assert.isNotNull(button(row).querySelector(".icon"));
        button(row).click();
      }
      assert.lengthOf(rows(), 2);
      addTrustedOrigin(origin, agent);
      setNativeClientAccess(agent, true);
      await waitFor(() => rows().length === 4, "new grants without reopening");
      const local = rows().find((row) => row.textContent?.includes(agent))!;
      assert.isFalse(button(local).hasAttribute("disabled"));
      button(local).click();
      await waitFor(() => rows().length === 3, "native removal");
      assert.equal(getPref("serverTrustedNativeClients"), "[]");
      assert.isFalse(isTrustedNativeClient(agent));
      assert.deepEqual(listTrustedOrigins(), [origin]);
      const previous = win;
      await closePreferences(previous);
      win = Zotero.Utilities.Internal.openPreferences(paneID);
      assert.notStrictEqual(win, previous);
      await waitFor(
        () => rows().length === 3,
        "saved permissions on reopening",
      );
      button(rows().find((row) => row.textContent?.includes(origin))!).click();
      await waitFor(() => rows().length === 2, "origin removal");
      assert.deepEqual(listTrustedOrigins(), []);
      assert.equal(
        await requestAccess("Banyan for WPS", "accept", origin),
        200,
      );
      await waitFor(() => rows().length === 3, "website reauthorization");
    } finally {
      if (win && !win.closed) await closePreferences(win);
    }
  });
});
