import type { RichText } from "@banyan/core/types/unit";
import { richTextFromRuns, RichTextRun } from "@banyan/core/richText/richText";
import {
  renderRichTextToFragment as renderRichTextPreviewToFragment,
  type RenderRichTextFragmentOptions,
} from "./richTextFragment";
import { sanitizeLink } from "@banyan/core/richText/html";
import { useL10n } from "../utils/locale";

type UnitStyle = Omit<RichTextRun, "value">;
type RenderRichTextOptions = RenderRichTextFragmentOptions;

/**
 * Where the editor is placed decides how much chrome it draws and how it is
 * sized.
 *
 * - `inline`: a framed control that sits among form fields and keeps its own
 *   editing height, like Zotero's note editor inside a section.
 * - `embedded`: a framed control that fills the remaining height of a pane it
 *   shares with another scroller, and scrolls its own content.
 * - `flush`: the editor is the surface itself, so the owning dialog or window
 *   provides the edges; the toolbar and the text area span its full width.
 */
export type RichTextEditorVariant = "inline" | "embedded" | "flush";

export type RichTextEditorOptions = {
  variant?: RichTextEditorVariant;
};

const NAV_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

type ToolbarCommand =
  "bold" | "italic" | "superscript" | "subscript" | "removeFormat";

export class RichTextEditor {
  private readonly rootEl: HTMLDivElement;
  private readonly editorEl: HTMLDivElement;
  private readonly toolbarEl: HTMLDivElement;
  private readonly buttons: Map<ToolbarCommand, HTMLButtonElement> = new Map();
  constructor(
    host: HTMLElement,
    { variant = "inline" }: RichTextEditorOptions = {},
  ) {
    // The component owns its own root instead of styling the caller's element:
    // the hosting container may be a layout box (a dialog body, a scroll area)
    // whose own classes must not leak into the editor frame.
    this.rootEl = document.createElement("div");
    this.rootEl.classList.add("banyan-richtext", `banyan-richtext--${variant}`);

    this.toolbarEl = this.createToolbar();
    this.editorEl = this.createEditor();
    this.rootEl.append(this.toolbarEl, this.editorEl);
    host.appendChild(this.rootEl);
    this.initToolbar();
    this.patchNavKey();
    this.bindEvent();
  }

  private createToolbar(): HTMLDivElement {
    const toolbar = document.createElement("div") as HTMLDivElement;
    toolbar.classList.add("banyan-richtext-toolbar");
    return toolbar;
  }

  private createEditor(): HTMLDivElement {
    const editor = document.createElement("div") as HTMLDivElement;
    editor.contentEditable = "true";
    editor.spellcheck = false;
    editor.classList.add("banyan-richtext-editor");
    if (!editor.hasAttribute("tabindex")) {
      editor.setAttribute("tabindex", "0");
    }
    return editor;
  }

  private initToolbar(): void {
    const t = useL10n(["richTextEditor.ftl"]);
    this.createTbButton(
      "bold",
      `${t("richtext-editor-format-bold")} (Ctrl+B)`,
      "banyan-icon-bold",
    );
    this.createTbButton(
      "italic",
      `${t("richtext-editor-format-italic")} (Ctrl+I)`,
      "banyan-icon-italic",
    );
    this.createTbButton(
      "superscript",
      `${t("richtext-editor-format-superscript")} (Ctrl+Shift+=)`,
      "banyan-icon-superscript",
    );
    this.createTbButton(
      "subscript",
      `${t("richtext-editor-format-subscript")} (Ctrl+=)`,
      "banyan-icon-subscript",
    );
    this.createTbButton(
      "removeFormat",
      t("richtext-editor-format-clear"),
      "banyan-icon-remove-format",
    );
  }

  private createTbButton(
    command: ToolbarCommand,
    tooltip: string,
    iocnName: string,
  ): Element {
    const button = document.createElement("button") as HTMLButtonElement;
    button.classList.add("banyan-toolbar-button", iocnName);
    button.setAttribute("title", tooltip);
    this.buttons.set(command, button);
    this.toolbarEl.appendChild(button);
    return button;
  }

  // Annomyous function to keep "this" context
  private updateState = (): void => {
    for (const [command, button] of this.buttons) {
      if (command === "removeFormat") {
        continue;
      }
      button.classList.toggle("active", document.queryCommandState(command));
    }
  };

  setRichText(richText: RichText): void {
    this.editorEl.textContent = "";
    this.editorEl.appendChild(renderRichTextToFragment(richText));
  }

  getRichText(): RichText {
    return richTextFromEditor(this.editorEl);
  }

  /**
   * Focus the text area and put the caret after the current value, so the
   * caller can keep typing where the edited value ends. A programmatic
   * `focus()` alone would otherwise land before the first character.
   */
  focusAtEnd(): void {
    this.editorEl.focus();
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(this.editorEl);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  private patchNavKey(): void {
    const onNavKeydown = (event: KeyboardEvent) => {
      if (!NAV_KEYS.has(event.key)) return;
      const selection = window.getSelection();
      if (!selection || typeof selection.modify !== "function") return;
      event.preventDefault();
      event.stopPropagation();
      // event.stopImmediatePropagation();
      const alter = event.shiftKey ? "extend" : "move";
      switch (event.key) {
        case "ArrowLeft":
          selection.modify(alter, "backward", "character");
          break;
        case "ArrowRight":
          selection.modify(alter, "forward", "character");
          break;
        case "ArrowUp":
          selection.modify(alter, "backward", "line");
          break;
        case "ArrowDown":
          selection.modify(alter, "forward", "line");
          break;
        case "Home":
          selection.modify(alter, "backward", "lineboundary");
          break;
        case "End":
          selection.modify(alter, "forward", "lineboundary");
          break;
        case "PageUp":
          selection.modify(alter, "backward", "page");
          break;
        case "PageDown":
          selection.modify(alter, "forward", "page");
          break;
        default:
          break;
      }
    };
    this.editorEl.addEventListener("keydown", onNavKeydown);
  }

  private bindEvent(): void {
    for (const [command, button] of this.buttons) {
      button.addEventListener("click", () => {
        // Deprecated but still a convenient way to implement rich text editing in Firefox ESR 140
        // https://developer.mozilla.org/en-US/docs/Web/API/Document/execCommand
        document.execCommand(command, false);
        this.updateState();
      });
    }
    this.editorEl.addEventListener("keydown", (event: KeyboardEvent) => {
      if (!event.ctrlKey) return;
      if (event.altKey || event.metaKey) return;
      if (event.key === "b" || event.key === "B") {
        event.preventDefault();
        document.execCommand("bold", false);
        this.updateState();
        return;
      }
      if (event.key === "i" || event.key === "I") {
        event.preventDefault();
        document.execCommand("italic", false);
        this.updateState();
        return;
      }
      if (event.key === "=" && event.shiftKey) {
        event.preventDefault();
        document.execCommand("superscript", false);
        this.updateState();
        return;
      }
      if (event.key === "=" && !event.shiftKey) {
        event.preventDefault();
        document.execCommand("subscript", false);
        this.updateState();
      }
    });
    this.editorEl.addEventListener("keyup", this.updateState, true);
    this.editorEl.addEventListener("mouseup", this.updateState, true);
    this.editorEl.addEventListener("input", this.updateState, true);
    document.addEventListener("selectionchange", this.updateState, true);
  }
}

export function renderRichTextToFragment(
  richText: RichText,
  options: RenderRichTextOptions = {},
): DocumentFragment {
  return renderRichTextPreviewToFragment(richText, document, options);
}

function richTextFromEditor(editor: HTMLElement): RichText {
  const units: RichTextRun[] = [];

  const sameStyle = (a: RichTextRun, b: UnitStyle): boolean => {
    return (
      a.bold === b.bold &&
      a.italic === b.italic &&
      a.script === b.script &&
      a.link === b.link &&
      a.color === b.color &&
      a.backgroundColor === b.backgroundColor
    );
  };

  const pushUnit = (value: string, style: UnitStyle): void => {
    if (!value) return;
    const last = units[units.length - 1];
    if (last && sameStyle(last, style)) {
      last.value += value;
      return;
    }
    units.push({ value, ...style });
  };

  const pushNewline = (style: UnitStyle): void => {
    if (units.length === 0) return;
    const last = units[units.length - 1];
    if (last.value.endsWith("\n")) return;
    pushUnit("\n", style);
  };

  const walk = (node: Node | null, style: UnitStyle): void => {
    if (!node) return;

    if (node.nodeType === Node.TEXT_NODE) {
      pushUnit(node.textContent ?? "", style);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    const nextStyle: UnitStyle = { ...style };

    if (tag === "strong" || tag === "b") nextStyle.bold = true;
    if (tag === "em" || tag === "i") nextStyle.italic = true;
    if (tag === "sup") nextStyle.script = "superscript";
    if (tag === "sub") nextStyle.script = "subscript";
    if (tag === "a") {
      const href = el.getAttribute("href");
      const link = sanitizeLink(href);
      if (link) nextStyle.link = link;
    }

    if (tag === "br") {
      pushNewline(style);
      return;
    }

    const isBlock = tag === "div" || tag === "p";
    const children = Array.from(el.childNodes);
    for (const child of children) {
      walk(child, nextStyle);
    }
    if (isBlock) {
      pushNewline(style);
    }
  };

  if (editor.childNodes.length > 0) {
    for (const child of Array.from(editor.childNodes)) {
      walk(child, {});
    }
  } else if (editor instanceof HTMLTextAreaElement) {
    pushUnit(editor.value ?? "", {});
  }

  return richTextFromRuns(units);
}
