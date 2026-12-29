// Shared session-update and permission-request fixtures for the subagent suites.
import type { RequestPermissionRequest, SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { SessionOptionsView } from "../../src/domain/acpProjection.js";
import { PNG_1X1_B64 } from "./png.js";

/** RequestPermissionRequest with allow/deny defaults; `over` deep-merges toolCall. */
export function permissionRequest(
  sessionId: string,
  over: Partial<RequestPermissionRequest> & { toolCall?: Partial<RequestPermissionRequest["toolCall"]> } = {},
): RequestPermissionRequest {
  const { toolCall, options, ...rest } = over;
  return {
    ...rest,
    sessionId,
    toolCall: { toolCallId: "t1", title: "Sandbox", ...(toolCall ?? {}) },
    options: options ?? [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };
}

/** A v1 `usage_update` session/update with the suite's default size. */
export function usageUpdate(
  used: number,
  cost?: { amount: number; currency: string },
  size = 200,
): SessionUpdate {
  return {
    sessionUpdate: "usage_update",
    used,
    size,
    ...(cost !== undefined ? { cost } : {}),
  } as SessionUpdate;
}

export type CursorFixture = {
  sessionUpdate: "cursor_update";
  cursorId: string;
  capabilities: unknown;
  anchor: { type: string; position: string; toolCallId?: string; messageId?: string };
  [key: string]: unknown;
};

/** A `cursor_update` with the anchor field chosen by `type`; capabilities default to fork. */
export function cursor(
  cursorId: string,
  type: string,
  id: string,
  position: string,
  options: { capabilities?: unknown; extra?: Record<string, unknown> } = {},
): CursorFixture {
  const capabilities = "capabilities" in options ? options.capabilities : { fork: {} };
  return {
    sessionUpdate: "cursor_update",
    cursorId,
    capabilities,
    anchor: { type, position, [type === "tool_call" ? "toolCallId" : "messageId"]: id },
    ...(options.extra ?? {}),
  };
}

/** A user/agent message chunk with one text block. */
export function chunk(role: "user" | "agent", messageId: string, text: string) {
  return { sessionUpdate: `${role}_message_chunk`, messageId, content: { type: "text", text } };
}

/** A user/agent message chunk carrying the shared 1x1 PNG. */
export function image(role: "user" | "agent", messageId: string) {
  return {
    sessionUpdate: `${role}_message_chunk`,
    messageId,
    content: { type: "image", data: PNG_1X1_B64, mimeType: "image/png" },
  };
}

/** A foreground-state idle update with a stop reason. */
export function idle(stopReason: string) {
  return { sessionUpdate: "state_update", state: "idle", stopReason };
}

/** A foreground-state running update. */
export const running = { sessionUpdate: "state_update", state: "running" };

/** An in-progress `tool_call` session update. */
export function toolCallUpdate(toolCallId: string): SessionUpdate {
  return {
    sessionUpdate: "tool_call",
    toolCallId,
    title: "run",
    kind: "other",
    status: "in_progress",
    content: [{ type: "content", content: { type: "text", text: "" } }],
  } as unknown as SessionUpdate;
}

/** The legacy-modes agent wire payload shared by the options suites. */
export function legacyModesPayload(currentModeId = "m1"): {
  modes: { currentModeId: string; availableModes: Array<{ id: string; name: string }> };
} {
  return {
    modes: {
      currentModeId,
      availableModes: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }],
    },
  };
}

/** The projected legacy-modes view shared by the options suites. */
export function legacyModesView(currentId = "m1"): SessionOptionsView {
  return {
    source: "modes",
    currentId,
    available: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }],
  };
}

/** The `configOptions` branch of an options view, or undefined for any other source. */
export function optionsViewConfigs(view: SessionOptionsView | undefined) {
  return view?.source === "configOptions" ? view : undefined;
}
