// Shared tool-call, tool-row, terminal and tool-action fixtures. Defaults live
// here so a new wire field is added once; suites override only what they check.
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";

export type ToolCallFrame = Extract<SessionUpdate, { sessionUpdate: "tool_call" }>;
export type ToolCallUpdateFrame = Extract<SessionUpdate, { sessionUpdate: "tool_call_update" }>;
import { createToolActions } from "../../src/host/toolActions.js";
import {
  KEEP,
  type NormalizedTerminalFields,
  type NormalizedUpdate,
} from "../../src/protocol/normalized.js";
import type { ToolItem } from "../../src/timeline/types.js";
import { createRecordingLog, type RecordingLog } from "./recordingLog.js";

/** Raw v1 `tool_call` wire payload; overrides replace the defaults and may
 *  carry malformed fields the reducer must still tolerate. */
export function toolCall(over: Record<string, unknown> = {}): ToolCallFrame {
  return {
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "T",
    ...over,
  } as unknown as ToolCallFrame;
}

/** Raw v1 `tool_call_update` wire payload; overrides replace the defaults. */
export function toolCallUpdate(over: Record<string, unknown> = {}): ToolCallUpdateFrame {
  return { sessionUpdate: "tool_call_update", toolCallId: "t1", ...over } as unknown as ToolCallUpdateFrame;
}

/** One `tool_call` content entry wrapping text (`{type:"content",...}`). */
export function toolTextContent(text: string): Record<string, unknown> {
  return { type: "content", content: { type: "text", text } };
}

/** A complete timeline tool row; overrides replace the defaults. */
export function toolItemFixture(over: Partial<ToolItem> & Record<string, unknown> = {}): ToolItem {
  return {
    type: "tool",
    id: "tool-1",
    toolCallId: "tc1",
    title: "Tool",
    kind: "edit",
    status: "done",
    content: "",
    html: "",
    ...over,
  } as unknown as ToolItem;
}

/** Terminal patch fields; unspecified fields keep their value. */
export function terminalFieldsFixture(overrides: Partial<NormalizedTerminalFields> = {}): NormalizedTerminalFields {
  return {
    command: KEEP,
    cwd: KEEP,
    size: KEEP,
    output: KEEP,
    exitStatus: KEEP,
    ...overrides,
  };
}

/** A normalized terminal update; `overrides` patch its fields. */
export function terminalUpdateFixture(
  terminalId: string,
  overrides: Partial<NormalizedTerminalFields> = {},
): NormalizedUpdate {
  return { kind: "terminal", terminalId, fields: terminalFieldsFixture(overrides) };
}

export type ToolActionsPortsOverrides = {
  resolvePath?: (path: string, cwd: string) => string | undefined;
  openLocation?: (path: string, line?: number) => Promise<void>;
  openDiff?: (title: string, oldText: string | null, newText: string) => Promise<void>;
  readTextFile?: (path: string) => Promise<string>;
  copyText?: (text: string) => Promise<void>;
};

/** Production `createToolActions` with recording ports and recorded adapters. */
export function toolActionsPorts(overrides: ToolActionsPortsOverrides = {}): {
  actions: ReturnType<typeof createToolActions>;
  recorded: RecordingLog;
  opened: { path: string; line?: number }[];
  diffs: { title: string; oldText: string | null; newText: string }[];
  copies: string[];
} {
  const recorded = createRecordingLog();
  const opened: { path: string; line?: number }[] = [];
  const diffs: { title: string; oldText: string | null; newText: string }[] = [];
  const copies: string[] = [];
  const openLocation = "openLocation" in overrides
    ? overrides.openLocation
    : async (path: string, line?: number) => { opened.push({ path, line }); };
  const openDiff = "openDiff" in overrides
    ? overrides.openDiff
    : async (title: string, oldText: string | null, newText: string) => {
      diffs.push({ title, oldText, newText });
    };
  const copyText = "copyText" in overrides
    ? overrides.copyText
    : async (text: string) => { copies.push(text); };
  const readTextFile = "readTextFile" in overrides
    ? overrides.readTextFile
    : async () => '{\n  "debug": true\n}\n';
  const actions = createToolActions({
    resolvePath: overrides.resolvePath ?? ((path: string) => (path.trim() === "" ? undefined : path)),
    openLocation,
    openDiff,
    copyText,
    readTextFile,
    log: recorded.log,
  });
  return { actions, recorded, opened, diffs, copies };
}
