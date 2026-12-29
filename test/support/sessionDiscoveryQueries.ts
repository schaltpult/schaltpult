// Agents-webview row projection, provider adapter and workbench draining
// queries: the observational facade over snapshots the real extension posts.

import assert from "node:assert/strict";

export type SessionRowLike = {
  type: string;
  id: string;
  agentName?: string;
  label: string;
  icon: string;
  command?: string;
  args?: unknown[];
  description?: string | undefined;
  tooltip?: string;
  cwd?: string;
  sessionId?: string;
};

export type ProviderLike = {
  onDidChangeTreeData(listener: (e: SessionRowLike | undefined) => void): { dispose(): void };
  getChildren(parent?: SessionRowLike): SessionRowLike[];
  getTreeItem(row: SessionRowLike): {
    iconPath?: { id?: string };
    command?: { command: string; arguments?: unknown[] };
  };
};

export type WebviewRow = {
  id: string;
  type: "agent" | "session" | "hint" | "load-more";
  label: string;
  description?: string;
  tooltip?: string;
  expanded?: boolean;
  spinner?: boolean;
  source?: "live" | "local";
  commandHint?: string;
  agentName?: string;
  cwd?: string;
  sessionId?: string;
};

export type WebviewSnapshot = { rev: number; rows: WebviewRow[]; focusedRowId: string | null };

export type DiscoveryQueries = {
  /** The compiled provider (real rows from the pure model). */
  provider: ProviderLike;
  /** Record one agents snapshot; later pushes are refresh invalidations. */
  recordSnapshot(snapshot: WebviewSnapshot): void;
  /** The latest snapshot's rows, oldest snapshot ignored until present. */
  rowsNow(): WebviewRow[];
  /** Observational reads (never user intent). */
  readRoot(): SessionRowLike[];
  readChildren(agent: SessionRowLike): SessionRowLike[];
  /** Tree-item iconPath ids observed for the agent row across reads. */
  agentIcons: string[];
  /** One coalesced workbench turn of microtasks. */
  turn(times?: number): Promise<void>;
  /** Drains the queued invalidation/readback queue: one coalesced root
   * invalidation per turn re-reads the expanded branch. Returns the number
   * of drained turns; asserts boundedness (finite — no sleep scheduling). */
  drainWorkbench(maxTurns?: number): Promise<number>;
  /** Pending queued invalidations (0 = quiescent). */
  pendingRefreshes(): number;
  /** Explicit workbench expand/collapse events. */
  fireExpand(element: SessionRowLike, sendIntent?: (raw: unknown) => void): void;
  fireCollapse(element: SessionRowLike, sendIntent?: (raw: unknown) => void): void;
};

const hintIcon = (r: WebviewRow): string => {
  if (r.type === "load-more") return "$(chevron-down)";
  if (r.id.endsWith(":loading")) return "$(loading~spin)";
  if (r.id.endsWith(":error")) return "$(error)";
  if (r.id.endsWith(":auth")) return "$(key)";
  if (r.id.endsWith(":consent")) return "$(shield)";
  return "$(info)";
};

const rowLike = (r: WebviewRow): SessionRowLike =>
  r.type === "agent"
    ? {
        type: "agent", id: r.id, agentName: r.agentName, label: r.label,
        description: r.description, tooltip: r.tooltip ?? "",
        icon: r.spinner ? "$(sync~spin)" : "$(robot)",
      }
    : r.type === "session"
      ? {
          type: "session", id: r.id, agentName: r.agentName ?? "", cwd: r.cwd ?? "",
          sessionId: r.sessionId ?? "", label: r.label, description: r.description,
          tooltip: r.tooltip ?? "", icon: "$(comment-discussion)",
        }
      : {
          type: "hint", id: r.id, label: r.label, icon: hintIcon(r),
          command: r.commandHint,
          args: r.commandHint === undefined ? undefined
            : r.commandHint === "schaltpult.chooseHistoryFolder" ? []
              : r.commandHint === "schaltpult.grantAgentAccess" ? [{ agentName: r.agentName }]
                : [{ agentName: r.agentName, cwd: r.cwd }],
        };

export function createDiscoveryQueries(): DiscoveryQueries {
  const disposable = { dispose(): void {} };
  const snapshots: WebviewSnapshot[] = [];
  const refreshQueue: number[] = [];
  const agentIcons: string[] = [];
  let expanded = false;

  const rowsNow = (): WebviewRow[] =>
    (snapshots.length > 0 ? snapshots[snapshots.length - 1]!.rows : []);

  const provider: ProviderLike = {
    onDidChangeTreeData: () => disposable,
    getChildren: (parent?: SessionRowLike): SessionRowLike[] => {
      const rows = rowsNow();
      if (parent === undefined) return rows.filter((r) => r.type === "agent").map(rowLike);
      const at = rows.findIndex((r) => r.id === parent.id);
      if (at < 0) return [];
      const out: WebviewRow[] = [];
      for (let i = at + 1; i < rows.length && rows[i]!.type !== "agent"; i += 1) out.push(rows[i]!);
      return out.map(rowLike);
    },
    getTreeItem: (row: SessionRowLike) => {
      const r = rowsNow().find((x) => x.id === row.id);
      const icon = r === undefined
        ? "$(info)"
        : r.type === "agent" ? (r.spinner ? "$(sync~spin)" : "$(robot)")
          : r.type === "session" ? "$(comment-discussion)" : hintIcon(r);
      const command = r === undefined || r.type === "agent" || r.commandHint === undefined ? undefined
        : r.type === "session"
          ? { command: "schaltpult.openSession", arguments: [{ agentName: r.agentName, cwd: r.cwd, sessionId: r.sessionId }] }
          : {
              command: r.commandHint,
              arguments: r.commandHint === "schaltpult.chooseHistoryFolder" ? []
                : r.commandHint === "schaltpult.grantAgentAccess" ? [{ agentName: r.agentName }]
                  : [{ agentName: r.agentName, cwd: r.cwd }],
            };
      return { iconPath: { id: icon.replace(/^\$\(|\)$/g, "") }, ...(command ? { command } : {}) };
    },
  };

  const readRoot = (): SessionRowLike[] => {
    const top = provider.getChildren(undefined) as SessionRowLike[];
    const agent = top[0];
    if (agent !== undefined) agentIcons.push(agent.icon);
    return top;
  };
  const readChildren = (agent: SessionRowLike): SessionRowLike[] =>
    provider.getChildren(agent) as SessionRowLike[];

  const turn = async (times = 30): Promise<void> => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  };

  const drainWorkbench = async (maxTurns = 24): Promise<number> => {
    let drained = 0;
    // Settle in-flight promise continuations first: a just-resolved deferred
    // schedules its discovery events on the microtask queue before any
    // invalidation lands here.
    await turn();
    while (refreshQueue.length > 0) {
      drained += 1;
      assert.ok(drained <= maxTurns, `workbench queue never quiesced within ${maxTurns} turns`);
      refreshQueue.splice(0); // one coalesced root invalidation per workbench turn
      readRoot();
      if (expanded) {
        const agent = provider.getChildren(undefined) as SessionRowLike[];
        if (agent[0] !== undefined) readChildren(agent[0]);
      }
      await turn();
    }
    return drained;
  };

  return {
    provider,
    recordSnapshot: (snapshot) => {
      if (snapshots.length > 0) refreshQueue.push(refreshQueue.length);
      snapshots.push(snapshot);
    },
    rowsNow,
    readRoot,
    readChildren,
    agentIcons,
    turn,
    drainWorkbench,
    pendingRefreshes: () => refreshQueue.length,
    fireExpand: (element, sendIntent) => {
      expanded = true;
      // Renderer parity (D13-15): expanding a collapsed branch toggles open;
      // the old tree's expand-event-on-expanded-row quirk (D-07 genuine
      // re-expansion) is the Refresh row action under the webview UI.
      if (rowsNow().find((r) => r.id === element.id)?.expanded !== true) {
        sendIntent?.({ command: "agents/toggle-expand", agentName: element.agentName });
      }
    },
    fireCollapse: (element, sendIntent) => {
      expanded = false;
      if (rowsNow().find((r) => r.id === element.id)?.expanded === true) {
        sendIntent?.({ command: "agents/toggle-expand", agentName: element.agentName });
      }
    },
  };
}
