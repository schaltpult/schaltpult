// The child and directed family: `child/*` and `directed/open`, mirroring `server/handlers/subagentControl.ts`.
// The moved bodies are the pre-extraction text; only closure access became `ctx.*`.

import type { FamilyHandlers } from "./types.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { OverviewCoordinator } from "../../agentOverview/coordinator.js";
import type { PanelDeps } from "../panelTypes.js";
import { CHILD_COMMANDS } from "./families.js";
import { childCancelEffect, childCancelSendFailedNotice, childStaleActionNotice, resolveDirectedCounterpart } from "../../application/chatCommands.js";

export type ChildHandlerCtx = {
  readonly coordinator: OverviewCoordinator;
  readonly deps: PanelDeps;
  post(frame: HostMessage): void;
};

export function createChildHandlers(ctx: ChildHandlerCtx): FamilyHandlers<typeof CHILD_COMMANDS> {
  return {
      "child/select": (intent) => {
        // Local breadcrumb navigation — selects an existing
        // view (root or ancestor child) at zero RPCs; membership revalidated.
        if (intent.childId !== undefined) ctx.coordinator.activateChild(intent.chatId, intent.childId);
        else ctx.coordinator.activate(intent.chatId, "panel");
        return;
      },
      "directed/open": (intent) => {
        // Click-time counterpart resolution — the entry is
        // looked up in the owning root directed store by messageId, the
        // counterpart participant is resolved through the live aggregate
        // (root session or announced child), and the switch is selection
        // ONLY. Unknown/stale ids fail closed with no diagnostic; a row the
        // store marked unlinked stays inert and is logged. The root
        // itself is reached from a child view through the childless
        // child/select emit instead.
        const chat = ctx.deps.registry.get(intent.chatId)?.chat;
        if (chat === undefined) return;
        const target = resolveDirectedCounterpart(chat, intent.messageId);
        if (target.acted) ctx.coordinator.activateChild(intent.chatId, target.childId);
        else if (target.reason === "not-linkable") ctx.deps.log.warn(`panel: directed/open ignored — message ${intent.messageId} is not linkable`);
        return;
      },
      "child/cancel-work": (intent) => {
        // The validated child cancel rides the EXISTING
        // aggregate authorization chain (fresh revalidation inside — hiding
        // the button is not authorization); with the show-child flow carrying
        // the owning ROOT chatId it dispatches from the child header strip too.
        const activation = ctx.coordinator.cancelChildWorkActivation(intent.chatId, intent.childId);
        if (activation === undefined) return;
        // Nothing for a sent/already-pending cancel; a refused or failed send says so (the
        // same notices and mapping as the server).
        switch (childCancelEffect(activation)) {
          case "none":
            return;
          case "stale-action":
            ctx.post(childStaleActionNotice(intent.chatId, intent.childId));
            return;
          case "send-failed":
            // An error with a `childId` also re-arms that child's cancel control.
            ctx.post(childCancelSendFailedNotice(intent.chatId, intent.childId));
            return;
        }
      },
  };
}
