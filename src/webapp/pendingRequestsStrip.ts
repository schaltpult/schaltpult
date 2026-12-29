// The pending-request strip controller. Build
// once, patch in place — discovery only. The strip's single control requests
// the existing zero-ACP selection intent; it never answers, declines, cancels
// or selects by itself, and it ignores Escape entirely.

import type { PendingStripRow } from "../agentOverview/pendingStrip.js";

/** The one stale-open sentence, verbatim. */
export const PENDING_STALE_COPY = "That conversation is no longer open.";

export type PendingRequestsStrip = {
  render(rows: readonly PendingStripRow[], overflow: boolean, visible: boolean): void;
  /** A click whose row left the snapshot between render and activation. */
  staleOpen(): void;
  dispose(): void;
};

type PendingRequestsStripOptions = {
  region: HTMLElement;
  list: HTMLElement;
  overflow: HTMLElement;
  status: HTMLElement;
  /** `childId` is present iff the row opens a child. */
  onOpen(chatId: string, childId?: string, projectId?: string): void;
  focusFallback(): HTMLElement | null;
};

/** Rows are keyed by owner pair: a root row and its child rows coexist. */
function rowKey(data: PendingStripRow): string {
  const own = data.childId === undefined ? data.chatId : `${data.chatId}\u0000${data.childId}`;
  return data.project === undefined ? own : `${data.project.projectId}\u0000${data.childId === undefined ? "root" : "child"}\u0000${own}`;
}

type RowView = {
  key: string;
  row: HTMLLIElement;
  title: HTMLSpanElement;
  meta: HTMLSpanElement;
  agent: HTMLSpanElement;
  summary: HTMLSpanElement;
  open: HTMLButtonElement;
};

export function createPendingRequestsStrip(opts: PendingRequestsStripOptions): PendingRequestsStrip {
  const views = new Map<string, RowView>();
  let disposed = false;

  function build(data: PendingStripRow): RowView {
    const row = document.createElement("li");
    row.className = "pending-request-row";
    row.dataset.role = "pending-request-row";
    row.dataset.chatId = data.chatId;
    if (data.childId !== undefined) row.dataset.childId = data.childId;
    if (data.project !== undefined) row.dataset.projectId = data.project.projectId;
    const main = document.createElement("div");
    main.className = "pending-request-main";
    main.dataset.role = "pending-request-main";
    const title = document.createElement("span");
    title.className = "pending-request-title";
    title.dataset.role = "pending-request-title";
    const meta = document.createElement("span");
    meta.className = "pending-request-meta";
    meta.dataset.role = "pending-request-meta";
    const agent = document.createElement("span");
    agent.className = "pending-request-agent";
    agent.dataset.role = "pending-request-agent";
    const separator = document.createElement("span");
    separator.textContent = " · ";
    const summary = document.createElement("span");
    summary.className = "pending-request-summary";
    summary.dataset.role = "pending-request-summary";
    meta.append(agent, separator, summary);
    main.append(title, meta);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "pending-request-open";
    open.dataset.role = "pending-request-open";
    open.dataset.chatId = data.chatId;
    open.textContent = "Open";
    open.addEventListener("click", () => opts.onOpen(data.chatId, data.childId, data.project?.projectId));
    row.append(main, open);
    return { key: rowKey(data), row, title, meta, agent, summary, open };
  }

  function patch(view: RowView, data: PendingStripRow): void {
    if (data.childId === undefined) {
      if (view.row.dataset.childId !== undefined) delete view.row.dataset.childId;
    } else if (view.row.dataset.childId !== data.childId) {
      view.row.dataset.childId = data.childId;
    }
    if (view.row.dataset.requestKind !== data.kind) view.row.dataset.requestKind = data.kind;
    const count = String(data.requestCount);
    if (view.row.dataset.requestCount !== count) view.row.dataset.requestCount = count;
    if (view.title.textContent !== data.title) view.title.textContent = data.title;
    if (view.title.title !== data.title) view.title.title = data.title;
    const agent = data.project === undefined ? data.agentDisplayName : `Project ${data.project.name} · ${data.agentDisplayName}`;
    if (view.agent.textContent !== agent) view.agent.textContent = agent;
    if (view.summary.textContent !== data.summary) view.summary.textContent = data.summary;
    const metaText = `${agent} · ${data.summary}`;
    if (view.meta.title !== metaText) view.meta.title = metaText;
    const label = data.childId === undefined
      ? `Open ${data.title}, ${agent}`
      : `Open subagent ${data.title}, ${agent}`;
    if (view.open.getAttribute("aria-label") !== label) view.open.setAttribute("aria-label", label);
  }

  /** The row that should receive focus when `focused` is removed: the next
   * surviving row's Open, else the previous one, else the caller's fallback. */
  function focusSuccessor(focused: RowView, survivor: (key: string) => boolean): HTMLElement | null {
    const byRow = new Map<Element, RowView>();
    for (const view of views.values()) byRow.set(view.row, view);
    const order = Array.from(opts.list.children)
      .map((element) => byRow.get(element))
      .filter((view): view is RowView => view !== undefined);
    const at = order.indexOf(focused);
    for (let i = at + 1; i < order.length; i++) {
      if (survivor(rowKeyOf(order[i]!))) return order[i]!.open;
    }
    for (let i = at - 1; i >= 0; i--) {
      if (survivor(rowKeyOf(order[i]!))) return order[i]!.open;
    }
    return null;
  }

  function render(rows: readonly PendingStripRow[], overflow: boolean, visible: boolean): void {
    if (disposed) return;
    const focused = document.activeElement as HTMLElement | null;
    const focusedView = [...views.values()].find((view) => view.open === focused);
    const nextIds = new Set(rows.map((data) => rowKey(data)));
    // Focus follows a REMOVAL only; a patch-in-place render never moves it.
    const focusedKey = focusedView === undefined ? undefined : rowKeyOf(focusedView);
    const focusedRemoved = focusedView !== undefined && focusedKey !== undefined && !nextIds.has(focusedKey);
    const focusAfter: HTMLElement | null = focusedRemoved
      ? focusSuccessor(focusedView!, (key) => nextIds.has(key))
      : null;

    for (const [key, view] of [...views]) {
      if (nextIds.has(key)) continue;
      views.delete(key);
      view.row.remove();
    }

    rows.forEach((data, index) => {
      const key = rowKey(data);
      const view = views.get(key) ?? build(data);
      if (!views.has(key)) views.set(key, view);
      patch(view, data);
      const current = opts.list.children[index] ?? null;
      if (current !== view.row) opts.list.insertBefore(view.row, current);
    });

    opts.region.dataset.count = String(rows.length);
    opts.region.dataset.overflow = overflow ? "true" : "false";
    opts.overflow.hidden = !overflow;
    opts.region.hidden = !visible || rows.length === 0;

    // A snapshot removal moves focus only when it removed the focused control;
    // it never announces anything by itself.
    if (focusedRemoved) (focusAfter ?? opts.focusFallback())?.focus();
  }

  function rowKeyOf(view: RowView): string {
    return view.key;
  }

  return {
    render,
    staleOpen() {
      opts.status.textContent = PENDING_STALE_COPY;
    },
    dispose() {
      disposed = true;
      for (const view of views.values()) view.row.remove();
      views.clear();
      opts.region.hidden = true;
      opts.region.dataset.count = "0";
      opts.status.textContent = "";
    },
  };
}
