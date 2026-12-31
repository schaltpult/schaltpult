// The filter of the Chats pane: its button, its box, and the rows it hides.
// The rows are the pane's own, so each keeps its menu and its subagents.

import type { AgentsMemory } from "../../client/agentProjects.js";
import type { OverviewComponent } from "../../webview/overviewComponent.js";
import { createPaneFilter, type PaneFilter } from "../../webview/paneFilter.js";

export function createChatsFilterFeature(ctx: {
  readonly region: HTMLElement;
  /** What holds the rows; the box goes above it. */
  readonly rows: HTMLElement;
  readonly button: HTMLElement;
  readonly view: Pick<OverviewComponent, "filter" | "focusFirst" | "activateFirst" | "isRow">;
  /** Outlives this page: a switch of project keeps the filter. */
  readonly memory: Pick<AgentsMemory, "chatsQuery">;
  changed(open: boolean): void;
}): Pick<PaneFilter, "apply" | "isOpen" | "close"> {
  const { view, memory } = ctx;
  const box = createPaneFilter({
    filter(query) {
      memory.chatsQuery = query;
      return view.filter(query);
    },
    focusFirst: () => view.focusFirst(),
    activateFirst: () => view.activateFirst(),
    isRow: element => view.isRow(element),
  }, { name: "chat.filter", toggle: { button: ctx.button, changed: ctx.changed } });
  ctx.region.insertBefore(box.root, ctx.rows);
  box.listen(ctx.rows);
  box.set(memory.chatsQuery ?? "");
  return {
    isOpen: box.isOpen,
    close: box.close,
    apply: () => { if (box.query() !== "") box.apply(); },
  };
}
