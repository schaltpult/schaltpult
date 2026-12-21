// The tool family: `tool/*` location opens, diff review, raw copy and item cancel.
// The moved bodies are the pre-extraction text; only closure access became `ctx.*`.

import type { ChatAggregate } from "../../chat/chatTypes.js";
import type { FamilyHandlers } from "./types.js";
import type { PanelDeps } from "../panelTypes.js";
import type { ToolItem } from "../../timeline/types.js";
import type { createToolActions } from "../../host/toolActions.js";
import { TOOL_COMMANDS } from "./families.js";
import { cancelToolItem, locateToolLocation } from "../../application/chatCommands.js";

export type ToolHandlerCtx = {
  readonly deps: PanelDeps;
  displayedTarget():
    | { chatId: string; childId: string; kind: "child" }
    | { chatId: string; kind: "root" }
    | undefined;
  openResolvedLocation(
    chatId: string,
    target: {
      toolCallId?: string;
      interactionId?: string;
      locationIndex: number;
      path?: string;
      line?: number;
      cwd?: string;
    },
  ): Promise<void>;
  storedToolItem(chat: ChatAggregate | undefined, toolCallId: string): ToolItem | undefined;
  readonly toolActions: ReturnType<typeof createToolActions>;
};

export function createToolHandlers(ctx: ToolHandlerCtx): FamilyHandlers<typeof TOOL_COMMANDS> {
  return {
      "tool/open-location": async (intent) => {
        // Both paths are host-resolved read-only opens: the path comes only
        // from host-captured state; the intent carries bounded ids.
        const entry = ctx.deps.registry.get(intent.chatId);
        const displayed = ctx.displayedTarget();
        const { location: loc, cwd } = entry === undefined
          ? { location: undefined, cwd: undefined }
          : locateToolLocation(entry, intent, {
              displayedChildId: displayed?.kind === "child" ? displayed.childId : undefined,
            });
        if (!("interactionId" in intent)) {
          await ctx.openResolvedLocation(intent.chatId, {
            toolCallId: intent.toolCallId,
            locationIndex: intent.locationIndex,
            path: loc?.path,
            line: loc?.line,
            cwd,
          });
          return;
        }
        await ctx.openResolvedLocation(intent.chatId, {
          interactionId: intent.interactionId,
          locationIndex: intent.index,
          path: loc?.path,
          line: loc?.line,
          cwd,
        });
        return;
      },
      "tool/review-diff": (intent) => {
        // The captured text never crossed the webview boundary; the diff
        // opens from host memory via the acp-diff: provider.
        const chat = ctx.deps.registry.get(intent.chatId)?.chat;
        ctx.toolActions.reviewDiff(ctx.storedToolItem(chat, intent.toolCallId), intent.diffIndex);
        return;
      },
      "tool/copy-raw": (intent) => {
        const chat = ctx.deps.registry.get(intent.chatId)?.chat;
        ctx.toolActions.copyRaw(ctx.storedToolItem(chat, intent.toolCallId), intent.field);
        return;
      },
      "tool/cancel-item": async (intent) => {
        // v2: the aggregate re-reads the advertised marker and owns the
        // refusal notice; the click itself never changes item state.
        const chat = ctx.deps.registry.get(intent.chatId)?.chat;
        if (chat === undefined) return;
        await cancelToolItem(chat, intent.toolRowId);
        return;
      },
  };
}
