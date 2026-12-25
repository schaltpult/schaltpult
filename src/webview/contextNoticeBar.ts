// The notice above the message box that the context window is nearly full.

import { CONTEXT_NOTICE_COPY, type ContextNotice } from "../presentation/contextNotice.js";
import { h } from "./dom.js";

export type ContextNoticeBar = {
  readonly root: HTMLElement;
  update(notice: ContextNotice | undefined): void;
};

export function createContextNoticeBar(env: {
  newChat(): void;
  /** Send the agent's command; false when the message box is not free for it. */
  compact(command: string): boolean;
  dismiss(): void;
}): ContextNoticeBar {
  const root = h("div", "context-notice");
  root.dataset.role = "context-notice";
  root.hidden = true;
  const text = h("p", "context-notice-text");
  text.setAttribute("role", "status");
  const button = (label: string, role: string, run: () => void): HTMLButtonElement => {
    const el = h("button", "btn-secondary");
    el.type = "button";
    el.dataset.role = role;
    el.textContent = label;
    el.addEventListener("click", run);
    return el;
  };
  let shown: ContextNotice | undefined;
  const compact = button("", "context-compact", () => {
    if (shown?.compact === undefined) return;
    if (env.compact(shown.compact)) env.dismiss();
    else text.textContent = CONTEXT_NOTICE_COPY.boxInUse;
  });
  root.append(text, compact, button(CONTEXT_NOTICE_COPY.newChat, "context-new-chat", env.newChat), button(CONTEXT_NOTICE_COPY.dismiss, "context-dismiss", env.dismiss));
  return {
    root,
    update(notice) {
      if (notice?.text !== shown?.text || notice?.compact !== shown?.compact) {
        shown = notice;
        root.hidden = notice === undefined;
        compact.hidden = notice?.compact === undefined;
        compact.textContent = notice?.compact === undefined ? "" : `Run /${notice.compact}`;
      }
      const next = notice?.text ?? "";
      if (text.textContent !== next) text.textContent = next;
    },
  };
}
