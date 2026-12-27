// The agent (markdown) row. It reads only what its parameters carry.

import { h } from "../dom.js";
import { createHtmlBody } from "../htmlBody.js";
import type { DecorateCodeBlocks, Item, RowHandle, TimelineEnv } from "../timelineView.js";
import { appendRowActions } from "./rowActions.js";

/** An agent message row: host-sanitized markdown html, with code-block chrome. */
export function buildAgentRow(item: Item, env: TimelineEnv, decorateCodeBlocks: DecorateCodeBlocks): RowHandle {
  const row = h("div", "row md");
  row.dataset.id = typeof item.id === "string" ? item.id : "";
  const showHtml = createHtmlBody(row, body => decorateCodeBlocks(body, env.copyText));
  let actions: string | undefined;
  const update = (next: Item): void => {
    showHtml(String(next.html ?? ""));
    const offered = JSON.stringify([next.forkAction, next.rewind]);
    if (offered === actions) return;
    actions = offered;
    for (const old of row.querySelectorAll(".row-actions, .row-rewind-confirm")) old.remove();
    appendRowActions(row, next, env);
  };
  update(item);
  return { el: row, update };
}
