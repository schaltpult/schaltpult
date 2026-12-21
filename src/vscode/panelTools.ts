// The host tool-action glue out of createPanel: the stored-item lookup, the
// tool-action adapter and the never-silent open-location seam. Reads no
// mutable panel state.

import type { ChatAggregate } from "../chat/chatTypes.js";
import type { TimelineItem, ToolItem } from "../timeline/types.js";
import type { HostMessage } from "../wire/protocol.js";
import type { PanelDeps } from "./panelTypes.js";
import { createToolActions } from "../host/toolActions.js";
import { resolveAgentPath as resolveLocationPath } from "../util/pathFamily.js";

export type PanelToolGluePort = {
  readonly deps: Pick<PanelDeps, "homeDir" | "pathExists" | "openLocation" | "openDiff" | "copyText" | "log">;
  post(frame: HostMessage): void;
  displayedTarget():
    | { chatId: string; childId: string; kind: "child" }
    | { chatId: string; kind: "root" }
    | undefined;
};

export function createPanelToolGlue(port: PanelToolGluePort) {
  const { deps, post, displayedTarget } = port;

  /** The stored ToolItem for a toolCallId, from the displayed scope's
   * snapshot — the ROOT chat's items in show-chat, the displayed child's items
   * in show-child (extraction must match the scope the
   * validator gated, or child rows fail "location is not stored"). */
  function storedToolItem(chat: ChatAggregate | undefined, toolCallId: string): ToolItem | undefined {
    const inItems = (items: readonly TimelineItem[]): ToolItem | undefined =>
      items.find((i): i is ToolItem => i.type === "tool" && i.toolCallId === toolCallId);
    // Same projection order hostState() uses for toolItems: child view reads
    // the displayed child node's snapshot; chat view reads the chat snapshot.
    const displayed = displayedTarget();
    if (displayed?.kind === "child") {
      const childNode = chat?.childNodes().find((n) => n.childId === displayed.childId);
      return inItems(childNode?.snapshot().items ?? []);
    }
    return inItems(chat?.snapshot().items ?? []);
  }

  // Host tool-action adapter — bounded ids + captured items
  // in, read-only location/diff/clipboard ports and explicit results out.
  const toolActions = createToolActions({
    resolvePath: (path, cwd) => resolveLocationPath(path, cwd, deps.homeDir?.()),
    pathExists: deps.pathExists,
    openLocation: deps.openLocation,
    openDiff: deps.openDiff,
    copyText: deps.copyText,
    log: deps.log,
  });

  /** The open seam never silently no-ops. The path resolves
   * against the session cwd host-side; every rejection becomes an inline
   * open-location-result failure push — never a rejection out of
   * handleIntent, never a modal. */
  async function openResolvedLocation(
    chatId: string,
    target: {
      toolCallId?: string;
      interactionId?: string;
      locationIndex: number;
      path?: string;
      line?: number;
      cwd?: string;
    },
  ): Promise<void> {
    const outcome = await toolActions.openLocation({
      chatId,
      key: target.toolCallId ?? target.interactionId ?? "unknown",
      locationIndex: target.locationIndex,
      location:
        target.path === undefined ? undefined : { path: target.path, line: target.line },
      cwd: target.cwd,
    });
    if (outcome.status !== "failed") return;
    post({
      t: "open-location-result",
      chatId,
      locationIndex: target.locationIndex,
      path: outcome.path,
      ok: false,
      reason: outcome.reason,
      ...(target.toolCallId !== undefined ? { toolCallId: target.toolCallId } : {}),
      ...(target.interactionId !== undefined ? { interactionId: target.interactionId } : {}),
    });
  }

  return { toolActions, storedToolItem, openResolvedLocation };
}
