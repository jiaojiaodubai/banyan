import { assert } from "chai";
import { ProgressBar } from "../src/utils/progressBar";

const PROGRESS_BAR_FRAGMENT = "content/integration/progressBar.xhtml";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll until `condition` holds. `open()` schedules the window one tick later
 * and `Services.ww.openWindow` loads it asynchronously, so a fixed delay is a
 * race on a loaded host; the caller only cares that the state eventually
 * arrives (or that it never does, for the absence assertions).
 */
async function waitFor(
  condition: () => boolean,
  description: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) {
      return;
    }
    await delay(20);
  }
  assert.fail(
    `timed out waiting for ${description}; windows: ${describeWindows()}`,
  );
}

/** Every open progress-bar chrome window, including ones we did not open. */
function findProgressBarWindows(): Window[] {
  const found: Window[] = [];
  const enumerator = Services.wm.getEnumerator("");
  while (enumerator.hasMoreElements()) {
    const win = enumerator.getNext() as Window;
    try {
      if (
        !win.closed &&
        win.document?.documentURI?.includes(PROGRESS_BAR_FRAGMENT)
      ) {
        found.push(win);
      }
    } catch {
      // A window may be torn down between enumeration and inspection.
    }
  }
  return found;
}

/** Diagnostic list of every window the enumerator sees, for failures. */
function describeWindows(): string {
  const descriptions: string[] = [];
  const enumerator = Services.wm.getEnumerator("");
  while (enumerator.hasMoreElements()) {
    const win = enumerator.getNext() as Window;
    try {
      descriptions.push(
        `${win.closed ? "closed" : "open"}:${win.document?.documentURI ?? "?"}`,
      );
    } catch {
      descriptions.push("dead-wrapper");
    }
  }
  return descriptions.join(", ");
}

describe("progress bar window lifecycle", function () {
  const opened: ProgressBar[] = [];

  function track(bar: ProgressBar): ProgressBar {
    opened.push(bar);
    return bar;
  }

  afterEach(async function () {
    for (const bar of opened.splice(0)) {
      bar.close("test cleanup");
    }
    // Window closing is asynchronous; wait so the next test starts clean.
    await delay(100);
  });

  // `open()` schedules the window one tick later. Closing in between used to
  // leave the timer running, so a bar appeared after the operation finished
  // and stayed for five minutes.
  it("does not open a window when closed before the delayed open runs", async function () {
    const bar = track(new ProgressBar(5_000));
    bar.open();
    bar.close();
    await delay(150);

    assert.isEmpty(
      findProgressBarWindows(),
      "a cancelled pending open must not create a window",
    );
  });

  // Two immediate `open()` calls both saw `isOpen === false` while the window
  // was still pending; each callback then overwrote `this.win` and the first
  // window became an orphan.
  it("keeps exactly one window for two immediate opens", async function () {
    const bar = track(new ProgressBar(5_000));
    bar.open();
    bar.open();
    await waitFor(
      () => findProgressBarWindows().length === 1,
      "one progress window",
    );

    assert.equal(
      findProgressBarWindows().length,
      1,
      `expected one progress bar (isOpen=${bar.isOpen}); windows: ${describeWindows()}`,
    );

    bar.close();
    await waitFor(
      () => findProgressBarWindows().length === 0,
      "the progress window to close",
    );
  });

  // The auto-close timer belongs to the instance and must still fire.
  it("closes its window after the configured timeout", async function () {
    const bar = track(new ProgressBar(120));
    bar.open();
    await waitFor(
      () => findProgressBarWindows().length === 1,
      "the progress window to open",
    );

    await waitFor(
      () => findProgressBarWindows().length === 0,
      "the timeout to close the tracked window",
    );
  });
});
