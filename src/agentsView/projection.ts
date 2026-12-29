// The pure Agents-view projection. Wraps
// buildSessionTree (the exact extension.ts state assembly) and flattens its
// AgentNode tree into the browser-safe flat row contract — copying every
// label/description/tooltip STRING BY REFERENCE from the model rows. The
// projection performs zero string building, reformatting or newline escaping;
// the model is the single source of every user-visible string. Pure: same
// inputs → JSON-equal output (pinned by test; the provider dedups on this).
// The host-monotonic rev is NOT owned here — the provider stamps it.

import {
  buildSessionTree,
  type SessionTreeState,
} from "../sessionTree/model.js";
import { deletionQuestions, SESSION_DELETION_COPY } from "../presentation/sessionDeletionCopy.js";
import type { AgentsRowAnnotation, AgentsRowView } from "./contract.js";
import { getOwnValue } from "../storage/dictionary.js";

type AgentsProjectionInput = {
  state: SessionTreeState;
  /** Host-owned expansion set — tier-2 rows of collapsed agents
   * are withheld from the snapshot unless `visibleAgents` overrides the
   * row filter (the snapshot still carries every tier-2 row; the
   * renderer hides collapsed branches from the flags). */
  expandedAgents: ReadonlySet<string>;
  /** Row-visibility override: when set, tier-2 rows of agents in THIS set
   * are projected even when collapsed (flags still follow expandedAgents). */
  visibleAgents?: ReadonlySet<string>;
  focusedRowId: string | null;
  /** Host annotations keyed by row id, merged over the projected row last. */
  annotations?: Record<string, AgentsRowAnnotation>;
};

type AgentsProjectionOutput = {
  rows: readonly AgentsRowView[];
  focusedRowId: string | null;
};

/** The model's hint command ids ARE the per-command discriminators:
 * schaltpult.refreshSessions / schaltpult.treeAuthenticate / schaltpult.grantAgentAccess /
 * schaltpult.chooseHistoryFolder / schaltpult.loadMoreSessions. */
function hintType(command: string | undefined): AgentsRowView["type"] {
  return command === "schaltpult.loadMoreSessions" ? "load-more" : "hint";
}

/** Merge a host annotation over a row without introducing own-undefined keys. */
function annotate(row: AgentsRowView, ann: AgentsRowAnnotation | undefined): AgentsRowView {
  if (ann === undefined) return row;
  return {
    ...row,
    ...(ann.openable !== undefined ? { openable: ann.openable } : {}),
    ...(ann.refreshable !== undefined ? { refreshable: ann.refreshable } : {}),
    ...(ann.status !== undefined ? { status: ann.status } : {}),
    ...(ann.confirm !== undefined ? { confirm: ann.confirm } : {}),
    ...(ann.description !== undefined ? { description: ann.description } : {}),
    ...(ann.tooltip !== undefined ? { tooltip: ann.tooltip } : {}),
    ...(ann.scopeLabel !== undefined ? { scopeLabel: ann.scopeLabel } : {}),
  };
}

/** Offered for a closed session of an allowed agent that advertises it. */
function deletionFacts(
  state: SessionTreeState,
  session: { agentName: string; cwd: string; sessionId: string; label: string; openInChat: boolean },
  agent: string,
): Pick<AgentsRowView, "deletion" | "openable" | "status"> {
  const { agentName, cwd, sessionId } = session;
  if (state.deleting?.some(ref => ref.agentName === agentName && ref.cwd === cwd && ref.sessionId === sessionId) === true) {
    return { openable: false, status: { tone: "info", text: SESSION_DELETION_COPY.running } };
  }
  if (session.openInChat || getOwnValue(state.capabilities, agentName)?.sessionDelete !== true || getOwnValue(state.consented, agentName) !== true) return {};
  return { deletion: deletionQuestions({ label: session.label, agent, sessionId }) };
}

export function projectAgentsSnapshot(input: AgentsProjectionInput): AgentsProjectionOutput {
  const { state, expandedAgents } = input;
  const visibleAgents = input.visibleAgents ?? expandedAgents;
  const annotations = input.annotations;
  const rows: AgentsRowView[] = [];
  for (const node of buildSessionTree(state)) {
    const expanded = expandedAgents.has(node.agentName);
    // Browser rows move the executable path to the tooltip (the host's
    // scope annotation takes its place). Native keeps shortCwd byte-for-byte.
    const browser = state.browser === true;
    const tooltip = browser && node.description !== undefined && node.description !== ""
      ? node.tooltip === undefined ? node.description : `${node.tooltip}\n${node.description}`
      : node.tooltip;
    const agentRow: AgentsRowView = {
      id: node.id,
      type: "agent",
      level: 1,
      label: node.label,
      description: browser ? undefined : node.description,
      tooltip,
      expanded,
      spinner: node.icon === "$(sync~spin)" ? true : undefined,
      agentName: node.agentName,
    };
    rows.push(annotate(agentRow, annotations?.[node.id]));
    if (!visibleAgents.has(node.agentName)) continue; // collapsed branch: tier-1 row only
    for (const child of node.children) {
      if (child.type === "session") {
        // Browser-only: a known capability record with no load/resume means
        // the row is visible but inert. An UNKNOWN record never claims that.
        const openable = state.browser === true
          && getOwnValue(state.capabilities, child.agentName) !== undefined
          && child.reopen === "none"
          ? false
          : undefined;
        const sessionRow: AgentsRowView = {
          id: child.id,
          type: "session",
          level: 2,
          label: child.label,
          description: child.description,
          tooltip: child.tooltip,
          source: child.source,
          agentName: child.agentName,
          cwd: child.cwd,
          sessionId: child.sessionId,
          ...(openable !== undefined ? { openable } : {}),
          ...deletionFacts(state, child, node.label),
        };
        rows.push(annotate(sessionRow, annotations?.[child.id]));
      } else if (child.type === "hint") {
        // Hint rows: cwd comes from the model's command args when present,
        // else the visible folder (matches the old tree's hint wiring).
        const arg = (child.args?.[0] ?? undefined) as { cwd?: string } | undefined;
        const hintRow: AgentsRowView = {
          id: child.id,
          type: hintType(child.command),
          level: 2,
          label: child.label,
          description: child.description,
          tooltip: child.tooltip,
          commandHint: child.command as AgentsRowView["commandHint"],
          // The model's hint icons
          // are the discriminator — $(loading~spin) → rotating spinner,
          // $(circle-slash) → unavailable slash; everything else keeps the
          // command glyph ($(error) retry stays the error icon).
          hintGlyph: child.icon === "$(loading~spin)" ? "spinner"
            : child.icon === "$(circle-slash)" ? "slash" : undefined,
          agentName: node.agentName,
          cwd: arg?.cwd ?? state.historyCwd,
          ...(child.methodId !== undefined ? { methodId: child.methodId } : {}),
        };
        rows.push(annotate(hintRow, annotations?.[child.id]));
      }
    }
  }
  return { rows, focusedRowId: input.focusedRowId };
}
