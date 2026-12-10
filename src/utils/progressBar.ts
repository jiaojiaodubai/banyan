import { getPref } from "./prefs";
import { createLogger } from "./logger";
import { listen } from "./lifecycle";

const log = createLogger("progress-bar");

const PROGRESS_BAR_URL =
  "chrome://zotero/content/integration/progressBar.xhtml";

/** `<html id>` of the progress bar document (see Zotero's progressBar.xhtml). */
const PROGRESS_BAR_DOCUMENT_ID = "progress-bar";

type ProgressSetter = (percent: number | null) => void;

type IO = {
  onLoad: (callback: ProgressSetter) => void;
};

export class ProgressBar {
  /** The most recently opened window, for callers that expect a single bar. */
  private win?: Window;
  /** Every window this instance opened; a race may otherwise orphan one. */
  private readonly windows = new Set<Window>();
  /** Delay scheduled by `open()` before the window is actually created. */
  private pendingOpenTimer?: number;
  /** Auto-close timer for the current window. */
  private timeoutId?: number;
  private readonly timeout: number;

  constructor(timeout?: number) {
    // / Default to user preference or 5 minutes
    this.timeout = timeout ?? getPref("progressTimeout") ?? 300000;
  }

  get isOpen(): boolean {
    return this.windows.size > 0;
  }

  open(): void {
    // An `open()` while one is pending or visible replaces it: two delayed
    // callbacks racing for `this.win` used to orphan the first window, which
    // then stayed on screen until the user closed it.
    this.close("replaced");

    // Open window asynchronously to avoid blocking
    this.pendingOpenTimer = setTimeout(() => {
      this.pendingOpenTimer = undefined;
      this.openWindow();
    }, 0) as unknown as number;
  }

  close(reason?: string): void {
    // A pending open would otherwise run after the owner asked to close and
    // pop up a bar nobody is tracking any more.
    if (this.pendingOpenTimer !== undefined) {
      clearTimeout(this.pendingOpenTimer);
      this.pendingOpenTimer = undefined;
    }
    if (this.timeoutId !== undefined) {
      clearTimeout(this.timeoutId);
      this.timeoutId = undefined;
    }

    const windows = Array.from(this.windows);
    this.windows.clear();
    for (const win of windows) {
      try {
        win.close();
      } catch {
        // The window may already be gone; the tracking set is cleared anyway.
      }
    }

    // Clear even when the tracked window was already dead, so `isOpen` and a
    // later `open()` never reuse a stale reference.
    this.win = undefined;

    if (windows.length) {
      log.debug(`progress bar closed${reason ? `: ${reason}` : ""}`);
    } else {
      log.debug(`progress bar not open${reason ? `, reason: ${reason}` : ""}`);
    }
  }

  private openWindow(): void {
    const io: IO = {
      onLoad: (callback: ProgressSetter) => {
        // Pass `null` to indicate indeterminate progress
        callback(null);
      },
    };
    let options = "chrome,centerscreen,resizable=false";
    if (Zotero.isLinux) {
      options += ",dialog=no";
    }
    const win = Services.ww.openWindow(
      // @ts-expect-error Services.ww.openWindow has incomplete type definitions
      null,
      PROGRESS_BAR_URL,
      "",
      options,
      io,
    ) as Window;

    this.win = win;
    this.windows.add(win);
    // A window closed by the user (or closed by Zotero) must leave the
    // tracking set; otherwise `isOpen` would stay true for a dead window.
    // `Services.ww.openWindow` loads `about:blank` first and unloading that
    // throwaway document is not a close, so the listener waits until the
    // progress-bar document itself goes away.
    listen(win, "unload", () => {
      const progressBarDocument =
        win.document?.documentElement?.id === PROGRESS_BAR_DOCUMENT_ID;
      if (!progressBarDocument && !win.closed) {
        return;
      }
      this.forgetWindow(win);
    });

    // @ts-expect-error Zotero.Utilities.Internal is not typed
    Zotero.Utilities.Internal.activate(this.win);

    this.timeoutId = setTimeout(() => {
      this.close();
    }, this.timeout) as unknown as number;
  }

  /** Drop one window from the tracking state after it really closed. */
  private forgetWindow(win: Window): void {
    this.windows.delete(win);
    if (this.win === win) {
      this.win = undefined;
    }
    if (!this.windows.size && this.timeoutId !== undefined) {
      clearTimeout(this.timeoutId);
      this.timeoutId = undefined;
    }
  }
}
