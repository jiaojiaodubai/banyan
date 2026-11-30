import { isValidExtraKey } from "@banyan/core/items/extra";
import { useL10n } from "../utils/locale";
import { unwrapDialogIO } from "../utils/window";
import { createLogger } from "../utils/logger";

const log = createLogger("extra-value-column-dialog");

const t = useL10n(["extraValueColumnDialog.ftl"]);

/** What the dialog reads from `window.arguments[0]`. */
export type IO = {
  /** Key currently configured, shown in the input. */
  key: string;
  /** Keys collected from the items the main item list currently shows. */
  suggestions: string[];
  /** Trimmed key on accept ("" clears it); null when cancelled. */
  result: string | null;
  deferred: {
    promise: Promise<void>;
    resolve: () => void;
  };
};

let io: IO | null = null;
let resolved = false;

window.addEventListener("load", init);
window.addEventListener("unload", () => {
  if (resolved || !io) return;
  resolved = true;
  io.result = null;
  io.deferred.resolve();
});

function init(): void {
  const arg = unwrapDialogIO<IO>(window.arguments?.[0]);
  if (!arg) {
    log.error("window IO is missing");
    return;
  }
  io = arg;
  renderSuggestions();
  bindEvents();
  const input = keyInput();
  if (input) {
    input.value = io.key;
    input.focus();
    input.select();
  }
}

function keyInput(): HTMLInputElement | null {
  return document.getElementById("key-input") as HTMLInputElement | null;
}

/** Fill the input's datalist with the keys found in the current item list. */
function renderSuggestions(): void {
  const list = document.getElementById(
    "key-suggestions",
  ) as HTMLDataListElement | null;
  if (!list) return;
  list.replaceChildren();
  for (const key of io?.suggestions ?? []) {
    const option = document.createElement("option");
    option.value = key;
    list.appendChild(option);
  }
}

function bindEvents(): void {
  document.getElementById("accept-button")?.addEventListener("click", accept);
  document.getElementById("cancel-button")?.addEventListener("click", cancel);
  document.addEventListener("keydown", onKeydown);
  // Accept on keyup: the datalist handles the same Enter keydown to apply a
  // highlighted suggestion, so the value is complete only when it fires.
  document.addEventListener("keyup", onKeyup);
  keyInput()?.addEventListener("input", hideError);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  event.preventDefault();
  cancel();
}

function onKeyup(event: KeyboardEvent): void {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  accept();
}

function accept(): void {
  const input = keyInput();
  const value = input?.value.trim() ?? "";
  if (value && !isValidExtraKey(value)) {
    showError(t("extra-value-column-dialog-invalid-key"));
    input?.focus();
    return;
  }
  settle(value);
}

function cancel(): void {
  settle(null);
}

function settle(result: string | null): void {
  if (!io || resolved) return;
  resolved = true;
  io.result = result;
  io.deferred.resolve();
  window.close();
}

function showError(message: string): void {
  const error = document.getElementById("error-info") as HTMLElement | null;
  if (!error) return;
  error.textContent = message;
  error.hidden = false;
}

function hideError(): void {
  const error = document.getElementById("error-info") as HTMLElement | null;
  if (error) error.hidden = true;
}
