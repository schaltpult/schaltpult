// The recovery family out of createPanel's INTENT_HANDLERS: the `recovery/*`
// retry, new-session and restart confirmations, mirroring
// `server/handlers/chatTurnRecovery.ts`. The moved bodies are the pre-extraction text;
// only closure access became `ctx.*`. The armed new-session chat id lives in
// `ctx.recovery`, a record owned by createPanel and shared by reference.

import {
  confirmReplacement,
  newSessionStaleNotice,
  replacementOutcomeNotice,
  restartConfirmNotice,
  retryFailedNotice,
  moveReplacementDraft,
  startReplacementSession,
} from "../../application/chatCommands.js";
import { RECOVERY_COMMANDS } from "./families.js";
import type { FamilyHandlers } from "./types.js";
import type { PanelDeps, RecoveryState } from "../panelTypes.js";
import type { CatalogEntry } from "../../discovery/catalog.js";
import type { ChatDisplayStore } from "../../wire/panelState.js";
import type { PanelViewName } from "../../wire/intentValidator.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { ConversationRecovery } from "../../host/conversationRecovery.js";
import type { ActivationOrigin } from "../../agentOverview/coordinator.js";


export type RecoveryHandlerCtx = {
  readonly deps: PanelDeps;
  readonly display: ChatDisplayStore;
  readonly recoveryCtl: ConversationRecovery;
  /** The one restart-arming path (shared with the overview card): launch pre-check, then arm. */
  armRestart(chatId: string, source: "recovery/restart-request" | "overview/restart-request"): boolean;
  readonly recovery: RecoveryState;
  post(frame: HostMessage): void;
  postRecovery(chatId: string): void;
  postRestart(chatId: string): void;
  setLoadOverlayState(chatId: string, up: boolean, label?: string): void;
  focusChat(chatId: string, origin?: ActivationOrigin): void;
  /** Settle a completed activation unless the user moved to another chat. */
  completeActivation(chatId: string): void;
  beginChat(entry: CatalogEntry, cwdDir?: string): Promise<void>;
  ui(): { view: PanelViewName; chatId: string };
  focusedChatId(): string;
};

export function createRecoveryHandlers(ctx: RecoveryHandlerCtx): FamilyHandlers<typeof RECOVERY_COMMANDS> {
  return {
      "recovery/retry": async (intent) => {
        // Retry targets the ORIGINAL (agent, cwd, sessionId)
        // establishment through the aggregate's retained intent — current
        // connection capabilities, no prompt replay, no session/new.
        const entry = ctx.deps.registry.get(intent.chatId);
        const chat = entry?.chat;
        if (!chat) return;
        const label = entry!.chat.sessionTitle() ?? entry!.agentName;
        ctx.setLoadOverlayState(intent.chatId, true, label);
        try {
          await chat.retryEstablishment();
        } catch (error) {
          ctx.deps.log.debug(`panel: recovery retry failed for ${intent.chatId}: ${String(error)}`);
          ctx.post({ ...retryFailedNotice(error), chatId: intent.chatId });
        }
        ctx.setLoadOverlayState(intent.chatId, false);
        ctx.completeActivation(intent.chatId); // fresh snapshot + updated card unless the user moved on
        return;
      },
      "recovery/new-session": (intent) => {
        // Arm the host-owned context-loss confirmation (consumed once).
        ctx.recovery.pendingNewSessionChatId = intent.chatId;
        ctx.postRecovery(intent.chatId);
        return;
      },
      "recovery/new-session-confirm": async (intent) => {
        // The arming is consumed once; a confirm counts only if this chat was the armed one
        // and its binding still needs recovery (the shared guard, as on the server).
        const armed = ctx.recovery.pendingNewSessionChatId;
        ctx.recovery.pendingNewSessionChatId = undefined;
        const entry = ctx.deps.registry.get(intent.chatId);
        const confirmed = confirmReplacement(armed, intent.chatId, entry?.chat);
        if (!confirmed.valid) {
          ctx.deps.log.warn(`panel: new-session confirm for ${intent.chatId} refused (${confirmed.reason})`);
          // The same chat-scoped notice frame the browser server sends (the shared webview renders
          // the timeline row and the bar entry).
          ctx.post(newSessionStaleNotice(intent.chatId));
          if (entry !== undefined) ctx.postRecovery(intent.chatId);
          return;
        }
        const cat = entry && ctx.deps.catalog().find((e) => e.name === entry.agentName);
        if (!entry || !cat) {
          if (entry !== undefined) {
            const notice = replacementOutcomeNotice({ kind: "unknown-agent" }, entry.agentName);
            if (notice !== undefined) ctx.post({ ...notice, chatId: intent.chatId });
          }
          ctx.postRecovery(intent.chatId);
          return;
        }
        // The unsent draft transfers ONLY after successful creation — a
        // failure preserves the original tab and its draft untouched.
        const outcome = await startReplacementSession(ctx.deps.chatService, cat, {
          chatId: intent.chatId,
          cwd: entry.cwd,
        });
        if (outcome.kind !== "started") {
          const notice = replacementOutcomeNotice(outcome, cat.name);
          if (notice !== undefined) ctx.post({ ...notice, chatId: intent.chatId });
          if (outcome.kind === "consent-required") {
            void ctx.beginChat(outcome.entry, entry.cwd); // consent was revoked mid-flight
          }
          return;
        }
        const newId = outcome.chatId;
        // The draft transfers only after the new chat exists and holds the view.
        const created =
          ctx.ui().view === "show-chat" && ctx.deps.registry.get(newId) !== undefined;
        if (created && moveReplacementDraft(ctx.display, intent.chatId, newId) !== undefined) {
          ctx.focusChat(newId); // re-push the view so the transferred draft renders
        }
        return;
      },
      "recovery/new-session-cancel": (intent) => {
        ctx.recovery.pendingNewSessionChatId = undefined;
        ctx.postRecovery(intent.chatId);
        return;
      },
      "recovery/restart-request": (intent) => {
        // Arm the host-owned confirmation lease (captures chat + generation) only under current
        // launch authority; the confirm-time reconnect stays authoritative.
        if (ctx.armRestart(intent.chatId, "recovery/restart-request")) {
          ctx.recovery.restartRefusalPosted = false;
          ctx.postRestart(intent.chatId);
        }
        return;
      },
      "recovery/restart-confirm": (intent) => {
        // Consume the lease, then retire the captured generation without
        // waiting for the hung prompt; the projection follows the restart.
        const refusalBefore = ctx.recovery.restartRefusalPosted;
        ctx.recovery.restartRefusalPosted = false;
        void ctx.recoveryCtl.confirmRestart(intent.chatId).then((outcome) => {
          // The restart port already posted a refusal verbatim; never add
          // a second notice for the same activation.
          const notice = restartConfirmNotice(outcome, refusalBefore || ctx.recovery.restartRefusalPosted);
          if (notice !== undefined) ctx.post({ ...notice, chatId: intent.chatId });
          ctx.recovery.restartRefusalPosted = false;
          if (ctx.deps.registry.get(intent.chatId) === undefined) return;
          ctx.postRestart(intent.chatId);
          if (intent.chatId === ctx.focusedChatId() && ctx.ui().view === "show-chat") {
            ctx.focusChat(intent.chatId); // fresh snapshot + binding/recovery card
          }
        });
        return;
      },
      "recovery/restart-cancel": (intent) => {
        ctx.recoveryCtl.cancelRestart(intent.chatId); // no effects beyond disarming
        ctx.recovery.restartRefusalPosted = false;
        ctx.postRestart(intent.chatId);
        return;
      },
  };
}
