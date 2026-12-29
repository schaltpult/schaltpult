// 3d.7: browser-only code-block chrome for a host-sanitized markdown body —
// a language label and a Copy action around each `pre`, never around the row.
// Idempotent per `pre` (`data-decorated`), and a no-op without either
// affordance, so the native mount keeps marked's own markup untouched.

import { h } from "./dom.js";
import { COPY_LABEL_MS, mountCopyButton, type CopyResult } from "./copyButton.js";

export type CopyTextBridge = (text: string) => Promise<CopyResult>;

/** 3d.7: the fence info string marked writes as `language-*` on `<code>`.
 * Host-sanitized class text only — the label is rendered via textContent. */
function codeLanguage(className: string): string | null {
  for (const part of className.split(/\s+/)) {
    if (part.startsWith("language-") && part.length > "language-".length) {
      return part.slice("language-".length);
    }
  }
  return null;
}

export function decorateCodeBlocks(body: HTMLElement, copyText?: CopyTextBridge): void {
  for (const pre of Array.from(body.querySelectorAll("pre"))) {
    if (pre.dataset.decorated === "1") continue;
    pre.dataset.decorated = "1";
    const language = codeLanguage(pre.querySelector("code")?.className ?? "");
    const wrapper = h("div", "code-block");
    const head = h("div", "code-head");
    if (language !== null) {
      const label = h("span", "code-lang");
      label.textContent = language;
      head.appendChild(label);
    }
    if (copyText !== undefined) {
      const copy = mountCopyButton({
        className: "code-copy acp-btn",
        attributes: { "data-variant": "ghost" },
        // The body is read at click time: a streaming re-render may have
        // replaced the code since this button was built.
        getText: () => pre.textContent ?? "",
        copy: text => copyText(text),
        copiedLabel: "Copied",
        feedbackMs: COPY_LABEL_MS,
      });
      head.appendChild(copy.button);
    }
    if (head.children.length === 0) continue;
    pre.replaceWith(wrapper);
    wrapper.append(head, pre);
  }
}
