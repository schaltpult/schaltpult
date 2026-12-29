// Shared Agents-row fixtures and renderer assertions across the renderer, row-key,
// shared-component and provider suites.
import assert from "node:assert/strict";
import type { AgentsRowView, AgentsSnapshot } from "../../src/agentsView/contract.js";
import type { Element } from "./fakeDom.js";

export function agentRow(over: Partial<AgentsRowView> = {}): AgentsRowView {
  return {
    id: "agent:claude", type: "agent", level: 1, label: "Claude",
    description: "acpgui", tooltip: "Claude\nHistory folder: /ws",
    expanded: true, agentName: "claude",
    ...over,
  };
}

export function liveSessionRow(over: Partial<AgentsRowView> = {}): AgentsRowView {
  return {
    id: "session:claude:/ws:s1", type: "session", level: 2,
    label: "Refactor (open in Chat)", description: "5m ago — Cannot reopen", source: "live",
    agentName: "claude", cwd: "/ws", sessionId: "s1",
    ...over,
  };
}

export function localSessionRow(over: Partial<AgentsRowView> = {}): AgentsRowView {
  return {
    id: "session:claude:/ws:s2", type: "session", level: 2,
    label: "Fix build", description: "1h ago — Earlier messages unavailable", source: "local",
    agentName: "claude", cwd: "/ws", sessionId: "s2",
    ...over,
  };
}

export function hintRow(over: Partial<AgentsRowView> = {}): AgentsRowView {
  return {
    id: "agent:claude:consent", type: "hint", level: 2,
    label: "Grant access…", commandHint: "schaltpult.grantAgentAccess", agentName: "claude",
    ...over,
  };
}

export function loadMoreRow(over: Partial<AgentsRowView> = {}): AgentsRowView {
  return {
    id: "agent:claude:load-more", type: "load-more", level: 2,
    label: "Load more…", commandHint: "schaltpult.loadMoreSessions", agentName: "claude",
    ...over,
  };
}

export function agentsSnapshot(
  input: { rev: number; rows: readonly AgentsRowView[]; focusedRowId?: string | null } & Partial<AgentsSnapshot>,
): AgentsSnapshot {
  const { rev, rows, focusedRowId = null, ...extra } = input;
  return { rev, rows, focusedRowId, ...extra };
}

/** Positional convenience for suites that reference rows in list order. */
export function agentsSnapshotAt(
  rev: number,
  rows: readonly AgentsRowView[],
  focusedRowId: string | null = null,
  extra: Partial<AgentsSnapshot> = {},
): AgentsSnapshot {
  return agentsSnapshot({ rev, rows, focusedRowId, ...extra });
}

export function rowById(root: Element, id: string): Element {
  const row = root.find((el) => el.dataset.rowId === id);
  assert.ok(row, `row ${id} rendered`);
  return row!;
}

export function intentsSent(
  view: { sent: Record<string, unknown>[] },
  command: string,
): Record<string, unknown>[] {
  return view.sent.filter((m) => m.command === command);
}

export function actionLabels(root: Element, rowId: string): Array<string | null> {
  return rowById(root, rowId).querySelectorAll(".icon-btn").map((b) => b.getAttribute("aria-label"));
}
