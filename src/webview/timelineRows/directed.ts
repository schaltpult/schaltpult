// One directed inter-session message row. Moved out of createTimelineView; it
// reads only what its parameters carry.

import { h } from "../dom.js";
import { fieldsOf } from "../../util/guards.js";
import type { DecorateCodeBlocks, Item, TimelineEnv } from "../timelineView.js";

/** One directed inter-session message —
 * host-built label verbatim via textContent, host-sanitized markdown html
 * via innerHTML (the same sink and sanitizer as agent rows — the
 * builder adds no string formatting of its own). A linked item's label
 * line is a native button; the click carries row identity ONLY (chatId +
 * messageId) — the host resolves the counterpart at click time. */
export function buildDirectedRow(item: Item, env: TimelineEnv, refreshed: boolean, decorateCodeBlocks: DecorateCodeBlocks, directedRows: Map<string, (next: Item) => void>): HTMLElement {
  const id = typeof item.id === "string" ? item.id : "";
  const messageId = typeof item.messageId === "string" ? item.messageId : "";
  const row = h("div", "row directed");
  row.dataset.id = id;
  const body = h("div", "directed-body md");
  let label: HTMLElement = h("div", "directed-label");
  let labelIsButton = false;
  row.append(label, body);
  let lastHtml = "";
  const linkOf = (next: Item): { linkable: boolean; linkTitle: string } => {
    const link = fieldsOf(next.link);
    return {
      linkable: link.linkable === true && messageId !== "",
      linkTitle: typeof link.linkTitle === "string" ? link.linkTitle : "",
    };
  };
  const render = (next: Item): void => {
    const { linkable, linkTitle } = linkOf(next);
    if (linkable !== labelIsButton) {
      // Swap the label form in place — the row node, its
      // position and the body stay untouched.
      const nextLabel = linkable ? h("button", "directed-label directed-link") : h("div", "directed-label");
      if (linkable) {
        nextLabel.setAttribute("type", "button");
        nextLabel.addEventListener("click", () => {
          // Row identity only — never a childId/sessionId. From a child
          // view the target is always the root (breadcrumb precedent).
          if (env.scope() === "root") env.emit("directed/open", { chatId: env.chatId(), messageId });
          else env.emit("child/select", { chatId: env.chatId() });
        });
      }
      label.replaceWith(nextLabel);
      label = nextLabel;
      labelIsButton = linkable;
    }
    label.classList.toggle("directed-muted", !linkable);
    label.textContent = String(next.label ?? "");
    if (!linkable && linkTitle !== "") label.setAttribute("title", linkTitle); // host string, verbatim
    else label.removeAttribute("title");
    const html = String(next.html ?? "");
    // Re-assign only on a real change — a metadata-only upsert leaves the
    // body node (and its parsed content) untouched.
    if (html !== lastHtml) {
      lastHtml = html;
      body.innerHTML = html;
      if (refreshed) decorateCodeBlocks(body, env.copyText);
    }
  };
  render(item);
  directedRows.set(id, render);
  return row;
}
