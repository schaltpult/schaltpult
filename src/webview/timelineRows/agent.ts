// The agent (markdown) row. Moved out of createTimelineView; it reads only
// what its parameters carry.

import { h } from "../dom.js";
import type { DecorateCodeBlocks, Item, TimelineEnv } from "../timelineView.js";
import { appendRowActions } from "./rowActions.js";

/** An agent message row: host-sanitized markdown html, code-block chrome in the refreshed presentation. */
export function buildAgentRow(item: Item, env: TimelineEnv, refreshed: boolean, decorateCodeBlocks: DecorateCodeBlocks): HTMLElement {
  const id = typeof item.id === "string" ? item.id : "";
  const row = h("div", "row md");
  row.dataset.id = id;
  // The ONLY innerHTML assignments — host-sanitized html from timeline/markdown.ts
  row.innerHTML = String(item.html ?? "");
  // 3d.7: chrome is added after the host sink, with DOM APIs only.
  if (refreshed) decorateCodeBlocks(row, env.copyText);
  appendRowActions(row, item, env);
  return row;
}
