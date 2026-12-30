// v2 `state_update.background`: the agent's list of work that runs independently
// of the foreground turn. The list only holds references; this module joins them
// with what the chat already knows. Pure: no RPC, no emission.

import type { BackgroundItemView } from "../wire/protocol.js";
import type { SubagentTreeRow } from "../agentOverview/treeProjection.js";
import type { BackgroundTerminalFacts, BackgroundToolFacts } from "../timeline/types.js";
import { boundedKeyPart } from "../messages/keyPart.js";
import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { isPlainObject } from "../util/guards.js";
import { truncateWithEllipsis } from "../util/truncate.js";

const LABEL_LIMIT = 200;

export type BackgroundSource = {
  tool(toolCallId: string): BackgroundToolFacts | undefined;
  terminal(terminalId: string): BackgroundTerminalFacts | undefined;
  subagent(sessionId: string): Pick<SubagentTreeRow, "childId" | "title" | "stateLabel"> | undefined;
};

function oneLine(text: string | undefined, fallback: string): string {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  if (line.length === 0) return fallback;
  return truncateWithEllipsis(line, LABEL_LIMIT);
}

/** The agent's own status word; listed work without one is running. */
function toolStatusLabel(status: string | undefined): string {
  switch (status) {
    case "pending": return "Waiting";
    case "paused": return "Paused";
    case "completed": return "Done";
    case "failed": return "Failed";
    case "cancelled": return "Cancelled";
    default: return SHARED_TERMS.runningWork;
  }
}

function idOf(entry: Record<string, unknown>, field: string): string | undefined {
  const value = entry[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The tool calls named by a background list. */
export function backgroundToolIds(list: readonly unknown[]): string[] {
  return list.flatMap((entry) => {
    const id = isPlainObject(entry) && entry.type === "tool_call" ? idOf(entry, "toolCallId") : undefined;
    return id === undefined ? [] : [id];
  });
}

/** One row per listed entry, in the agent's order, so the list always matches the count. */
export function projectBackgroundWork(list: readonly unknown[], source: BackgroundSource): BackgroundItemView[] {
  return list.map((entry, index): BackgroundItemView => {
    const raw = isPlainObject(entry) ? entry : {};
    const terminalId = raw.type === "terminal" ? idOf(raw, "terminalId") : undefined;
    if (terminalId !== undefined) {
      const terminal = source.terminal(terminalId);
      return {
        key: `terminal:${boundedKeyPart(terminalId)}`,
        kind: "terminal",
        label: oneLine(terminal?.command, "Terminal"),
        status: terminal?.statusLabel ?? SHARED_TERMS.runningWork,
        ...(terminal?.cwd !== undefined ? { detail: terminal.cwd } : {}),
        ...(terminal?.rowId !== undefined ? { rowId: terminal.rowId, terminalId } : {}),
        ...(terminal?.canStop === true ? { canStop: true } : {}),
      };
    }
    const toolCallId = raw.type === "tool_call" ? idOf(raw, "toolCallId") : undefined;
    if (toolCallId !== undefined) {
      const tool = source.tool(toolCallId);
      return {
        key: `tool:${boundedKeyPart(toolCallId)}`,
        kind: "tool",
        label: oneLine(tool?.title, "Tool call"),
        status: toolStatusLabel(tool?.status),
        ...(tool !== undefined ? { rowId: tool.rowId } : {}),
        ...(tool?.canStop === true ? { canStop: true } : {}),
      };
    }
    const sessionId = raw.type === "subagent" ? idOf(raw, "sessionId") : undefined;
    if (sessionId !== undefined) {
      const child = source.subagent(sessionId);
      return {
        key: `subagent:${boundedKeyPart(sessionId)}`,
        kind: "subagent",
        label: oneLine(child?.title, "Subagent"),
        status: child?.stateLabel ?? SHARED_TERMS.runningWork,
        ...(child !== undefined ? { childId: child.childId } : {}),
      };
    }
    return { key: `other:${index}`, kind: "other", label: "Background task", status: SHARED_TERMS.runningWork };
  });
}
