// The chat family: turn, queue, close, anchor, auth, interaction answers, options and reconnect, mirroring `server/handlers/chatInteractions.ts` and its neighbours.
// The moved bodies are the pre-extraction text; only closure access became `ctx.*`.

import { agentDisplayName, type CatalogEntry } from "../../discovery/catalog.js";
import type { ChatAggregate } from "../../chat/chatTypes.js";
import type { ChatDisplayStore } from "../../wire/panelState.js";
import type { ChatOpRouter } from "../../chat/chatRegistry.js";
import type { FamilyHandlers } from "./types.js";
import type { MessageCenter } from "../../messages/messageCenter.js";
import type { ContinueContinuation, PanelHost } from "../panelTypes.js";
import { CHAT_COMMANDS } from "./families.js";
import { reconnectWithConsent } from "../../application/chatService.js";
import { answerUsageLimit, setChatAutoContinue, answerElicitation, answerPermission, saveAnsweredRule, cancelCapturedTurn, clearQueuedPrompts, earlierPromptsFrame, dismissTurnHealth, forkChat, readQueuedPromptText, reconnectFailedNotice, removeQueuedPrompt, resolveUrlCard, resumeQueuedPrompts, sendWaitingPrompt, updateScheduledPrompt, rewindChat, selectSessionOption, signOutChat, setChatAutoApprove } from "../../application/chatCommands.js";
import { clearFavoriteFailure, clearFieldFailures, clearOptionFailure, favoriteFailure } from "../../messages/optionFailures.js";
import { savedPromptsAnswer, type SavedPromptsRequest } from "../../chat/savedPrompts.js";
import { chatFilesFrame } from "../../files/chatFiles.js";
import { queuedPromptTextFrame } from "../../presentation/queueText.js";
import type { PartialFormValues } from "../../application/partialForms.js";
import { panelLogLine } from "../panelLog.js";
import { otherAgents, planContinueWith, raiseContinueProblem } from "../../application/continueWith.js";

export type ChatHandlerCtx = Pick<PanelHost, "deps" | "post" | "focusedChatId" | "focusChat"> & {
  answerOwner(): { childId: string | undefined };
  /** Settle a finished open on its overview card and the view, unless the user moved on. */
  completeActivation(chatId: string): void;
  closeChat(chatId: string): Promise<void>;
  confirmStopAndClose(chatId: string): Promise<void>;
  cancelCloseDecision(chatId: string): void;
  readonly display: ChatDisplayStore;
  liveChat(): ChatAggregate | undefined;
  readonly messageCenter: MessageCenter;
  readonly opRouter: ChatOpRouter;
  postTurnHealth(chatId: string): void;
  repostFocusedInteractions(chatId: string): void;
  requestReconnectConsent(entry: CatalogEntry): Promise<boolean>;
  continueWith(entry: CatalogEntry, continuation: ContinueContinuation): Promise<void>;
  setPopupKey(on: boolean): void;
  setPartialForm(owner: { chatId: string; childId?: string; interactionId: string; values: PartialFormValues }): void;
  titleOf(chatId: string, agentName: string): string;
};

export function createChatHandlers(ctx: ChatHandlerCtx): FamilyHandlers<typeof CHAT_COMMANDS> {
  async function answerSavedPrompts(intent: SavedPromptsRequest & { chatId: string }): Promise<void> {
    const store = ctx.deps.savedPrompts;
    if (store !== undefined) ctx.post({ t: "saved-prompts", chatId: intent.chatId, ...await savedPromptsAnswer(store, intent) });
  }
  return {
      "chat/list-files": async (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry !== undefined) ctx.post(await chatFilesFrame(intent.chatId, entry.cwd, intent.path));
      },
      "chat/saved-prompts": answerSavedPrompts,
      "chat/saved-prompt-set": answerSavedPrompts,
      "chat/saved-prompt-remove": answerSavedPrompts,
      "chat/continue-options": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry === undefined) return;
        ctx.post({
          t: "continue-options",
          chatId: intent.chatId,
          agents: otherAgents(ctx.deps.catalog(), entry.agentName),
        });
        return;
      },
      "chat/continue-with": async (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry === undefined) return;
        const catalog = ctx.deps.catalog();
        const plan = planContinueWith({
          catalog,
          source: {
            chatId: intent.chatId,
            agentName: entry.agentName,
            cwd: entry.cwd,
            title: ctx.titleOf(intent.chatId, entry.agentName),
            agentDisplayName: agentDisplayName(catalog, entry.agentName),
            items: entry.chat.snapshot().items,
          },
          targetAgentName: intent.agent,
          scope: intent.scope,
        });
        if (!plan.ok) {
          raiseContinueProblem(ctx.messageCenter, intent.chatId, plan.problem, {
            log: line => ctx.deps.log.warn(`panel: ${line}`),
          });
          return;
        }
        await ctx.continueWith(plan.entry, {
          kind: "continue",
          cwdDir: plan.cwd,
          sourceChatId: intent.chatId,
          text: plan.text,
          cut: plan.cut,
        });
        return;
      },
      "chat/cancel-turn": async (intent) => {
        // Only a captured identity may cancel — the renderer
        // captured it at action construction; no unguarded path remains.
        const live = ctx.liveChat();
        if (!live) return;
        const cancel = cancelCapturedTurn(live, intent);
        if (!cancel.acted) {
          ctx.deps.log.warn("panel: cancel-turn without a captured turn identity");
          return;
        }
        await cancel.accepted;
        return;
      },
      "chat/fork": async (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry === undefined) return;
        const result = await forkChat(ctx.deps.chatService, ctx.display, {
          chatId: intent.chatId,
          title: ctx.titleOf(intent.chatId, entry.agentName),
          ...(intent.rowId !== undefined ? { rowId: intent.rowId } : {}),
        });
        if (!result.ok) {
          // A failed open closed its chat: go back to the source, where the reason is shown.
          if (ctx.deps.registry.get(ctx.focusedChatId()) === undefined && ctx.deps.registry.get(intent.chatId) !== undefined) {
            ctx.focusChat(intent.chatId);
          }
          ctx.post(result.notice);
          return;
        }
        ctx.completeActivation(result.chatId);
        // Re-push the view so the prompt to edit renders.
        if (result.draft !== undefined && ctx.focusedChatId() === result.chatId) ctx.focusChat(result.chatId);
        return;
      },
      "chat/rewind": async (intent) => {
        const { chatId, rowId } = intent;
        const entry = ctx.deps.registry.get(chatId);
        if (entry === undefined) return;
        const result = await rewindChat(entry.chat, ctx.display, { chatId, rowId });
        if (!result.ok) ctx.post(result.notice);
        else if (ctx.focusedChatId() === chatId) ctx.post(result.frame);
        return;
      },
      "chat/dismiss-health": (intent) => {
        // The aggregate decides; the reply frame always follows.
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry === undefined) return;
        dismissTurnHealth(entry.chat, intent);
        ctx.postTurnHealth(intent.chatId);
        return;
      },
      "chat/queue-remove": (intent) => {
        // Strict registry resolve for THIS chatId — a waiting row is
        // removed, a delivering row asks the agent to cancel it. A forged or
        // foreign id is refused by the aggregate and logged, never an error surface.
        const entry = ctx.deps.registry.get(intent.chatId);
        if (!entry) return;
        // notify → queued-prompts push
        if (!removeQueuedPrompt(entry.chat, intent.id).acted) ctx.deps.log.warn(panelLogLine.queueRemoveUnknown());
        return;
      },
      "chat/queue-clear": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (!entry) return;
        clearQueuedPrompts(entry.chat, intent.includeNext === true); // Clear all clears queued only; Discard clears queued + next
        return;
      },
      "chat/queue-resume": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (!entry) return;
        resumeQueuedPrompts(entry.chat); // clears a Stop pause; idle head drains immediately
        return;
      },
      "chat/queue-update": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry && !updateScheduledPrompt(entry.chat, intent).acted) ctx.deps.log.warn("panel: chat/queue-update for an unknown scheduled message");
      },
      "chat/queue-send": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry && !sendWaitingPrompt(entry.chat, intent.id).acted) ctx.deps.log.warn("panel: chat/queue-send for a message that is not waiting");
      },
      "chat/limit-continue": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry && !answerUsageLimit(entry.chat, intent).acted) ctx.deps.log.warn("panel: chat/limit-continue without an offer");
      },
      "chat/limit-dismiss": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry && !answerUsageLimit(entry.chat, intent).acted) ctx.deps.log.warn("panel: chat/limit-dismiss without an offer");
      },
      "chat/limit-auto": (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry) setChatAutoContinue(entry.chat, intent.mode);
      },
      "chat/queue-show": (intent) => {
        // Strict registry resolve; the answer is connection-scoped and
        // always sent (present/absent) so the renderer never waits forever.
        const entry = ctx.deps.registry.get(intent.chatId);
        const outcome = entry === undefined ? { present: false as const } : readQueuedPromptText(entry.chat, intent.id);
        ctx.post(queuedPromptTextFrame(intent.chatId, intent.id, outcome));
        return;
      },
      "chat/prompts": (intent) => {
        const { promptHistory, history } = ctx.deps;
        if (promptHistory !== undefined) ctx.post(earlierPromptsFrame(intent.chatId, promptHistory, (...session) => history?.titleOf?.(...session)));
        return;
      },
      "chat/cancel-load": () => {
        // User-initiated — identical rollback path in the
        // aggregate (restore + "Load cancelled" notice, no error item).
        ctx.liveChat()?.cancelLoad();
        return;
      },
      "chat/stop": async () => {
        // The palette/stop entrypoint uses the SAME guard as the card;
        // never a second decision authority.
        const chatId = ctx.focusedChatId();
        if (chatId) await ctx.closeChat(chatId);
        return;
      },
      "chat/close-stop": async (intent) => {
        await ctx.confirmStopAndClose(intent.chatId);
        return;
      },
      "chat/close-keep": (intent) => {
        ctx.cancelCloseDecision(intent.chatId);
        return;
      },
      "chat/anchor": (intent) => {
        ctx.display.setAnchor(intent.chatId, {
          ...(intent.anchorItemId !== undefined
            ? { anchorItemId: intent.anchorItemId }
            : {}),
          pinned: intent.pinned,
        });
        return;
      },
      "chat/auth-pick": (intent) => {
        ctx.deps.auth?.selectMethod(intent.chatId, intent.methodId);
        return;
      },
      "chat/auth-cancel": (intent) => {
        ctx.deps.auth?.cancel(intent.chatId);
        return;
      },
      "chat/auth-sign-in": (intent) => {
        ctx.deps.registry.get(intent.chatId)?.chat.requestSignIn();
        return;
      },
      "chat/auth-sign-out": async (intent) => {
        const entry = ctx.deps.registry.get(intent.chatId);
        if (entry !== undefined) ctx.post(await signOutChat(entry.chat, intent.chatId));
        return;
      },
      "chat/auth-return": (intent) => {
        // Return targets the OWNING conversation — never an unrelated
        // chat — and reveals the panel through the existing host path.
        if (ctx.deps.registry.get(intent.chatId)) ctx.focusChat(intent.chatId);
        ctx.deps.revealPanel?.();
        return;
      },
      "chat/permission-answer": async (intent) => {
        // Resolve strictly by the validated chatId; the tracker is
        // exactly-once, so a raced/duplicate intent settles at most once.
        const live = ctx.deps.registry.get(intent.chatId)?.chat;
        if (!live) return;
        const answered = answerPermission(live, intent, ctx.answerOwner());
        if (!answered.settled) ctx.deps.log.warn(panelLogLine.permissionAnswerIgnored(intent.interactionId, answered.reason));
        else if (answered.rule !== undefined) {
          const notice = await saveAnsweredRule(ctx.deps.savePermissionRule, answered.rule, intent.chatId);
          if (notice !== undefined) ctx.post(notice);
        }
        return;
      },
      "chat/elicitation-answer": (intent) => {
        const live = ctx.deps.registry.get(intent.chatId)?.chat;
        if (!live) return;
        // Re-validate against the captured schema with the pure
        // module — the webview is untrusted; forged/bypassed values never
        // reach the tracker. Values are rebuilt from primitives.
        const answered = answerElicitation(live, intent, ctx.answerOwner(), {
          onRejected: ({ errorFields, unsupportedRequired }) => ctx.deps.log.warn(
            panelLogLine.elicitationRejected([...errorFields, ...(unsupportedRequired ? ["unsupported required fields"] : [])]),
          ),
        });
        if (answered.kind === "cancelled-unconstructable" || answered.kind === "cancelled-invalid") {
          // Never strand the card — the renderer already disabled
          // its buttons. The tracker request settled as cancelled; push
          // a re-render so the card closes instead of freezing pending.
          ctx.repostFocusedInteractions(intent.chatId);
          return;
        }
        if (answered.kind === "not-pending" || answered.kind === "no-pending-card") {
          ctx.deps.log.warn(`panel: elicitation answer ignored — interaction ${intent.interactionId} is not pending`);
        } else if (answered.kind === "not-a-form") {
          // The URL path is chat/url-open; an accept here is inert.
          ctx.deps.log.warn(`panel: elicitation accept ignored — interaction ${intent.interactionId} is not a form`);
        }
        return;
      },
      "chat/partial-form": (intent) => {
        ctx.setPartialForm({
          chatId: intent.chatId,
          ...(intent.childId !== undefined ? { childId: intent.childId } : {}),
          interactionId: intent.interactionId,
          values: intent.values,
        });
        return;
      },
      "chat/auto-approve-toggle": (intent) => {
        // One host-owned chat-scoped boolean; both surfaces
        // (card control, options panel) read the same push.
        const entry = ctx.deps.registry.get(intent.chatId);
        if (!entry) return;
        setChatAutoApprove(entry.chat, intent.enabled);
        ctx.repostFocusedInteractions(intent.chatId);
        return;
      },
      "chat/url-open": async (intent) => {
        // The card is the consent — no extra dialog. The HOST validates
        // via URL() parse (http/https only) and resolves accept only when the
        // opener succeeds (the webview-sent id, never a URL, is the
        // only thing trusted here).
        const chat = ctx.deps.registry.get(intent.chatId)?.chat;
        const resolved = resolveUrlCard(chat, intent.interactionId, intent.childId);
        if (resolved.kind === "no-card") return;
        if (resolved.kind === "not-openable") {
          ctx.post({ t: "url-open-result", chatId: intent.chatId, interactionId: intent.interactionId, ok: false, reason: "only http/https links can be opened" });
          return;
        }
        try {
          const ok = await ctx.deps.openExternal?.(resolved.url);
          if (ok !== true) throw new Error("opener did not succeed");
          chat?.resolveInteraction(intent.interactionId, { action: "accept" });
        } catch (error) {
          ctx.post({ t: "url-open-result", chatId: intent.chatId, interactionId: intent.interactionId, ok: false, reason: String((error as Error)?.message ?? error) });
        }
        return;
      },
      "chat/option-select": async (intent) => {
        // The aggregate serializes the RPC per chat; the
        // authoritative push rides session-meta. A failure posts the rollback
        // frame and returns a field-scoped Failure for the boundary to raise.
        const entry = ctx.deps.registry.get(intent.chatId);
        const chat = entry?.chat;
        if (!chat) return undefined;
        return selectSessionOption(
          chat,
          { chatId: intent.chatId, configId: intent.configId, value: intent.value },
          {
            clearFailure: () => { clearOptionFailure(ctx.messageCenter, intent.chatId); }, // a new pick clears the old failure
            post: (frame) => ctx.post(frame),
          },
        );
      },
      "chat/option-favorite": async (intent) => {
        // Host-authoritative — the agent name comes from the registry,
        // never the payload; a rejected/foreign intent writes and pushes
        // nothing. The echo rides model-favorites; reload replays the view field.
        const entry = ctx.deps.registry.get(intent.chatId);
        if (!entry || ctx.deps.modelFavorites === undefined) return undefined;
        clearFavoriteFailure(ctx.messageCenter, intent.chatId); // the new intent settles the old failure
        const result = await ctx.deps.modelFavorites.set(entry.agentName, intent.configId, intent.value, intent.favorite);
        if (!result.ok) {
          ctx.deps.log.error(`panel: chat/option-favorite failed (${result.reason}${result.diagnostic === undefined ? "" : `: ${result.diagnostic}`})`);
          return { ok: false as const, failure: favoriteFailure(intent.chatId, intent.configId, result.reason) };
        }
        ctx.post({
          t: "model-favorites",
          chatId: intent.chatId,
          favorites: ctx.deps.modelFavorites.forAgent(entry.agentName),
        });
        return undefined;
      },
      "chat/popup-state": (intent) => {
        ctx.setPopupKey(intent.open); // Belt 2
        // The options panel's old error line cleared with the panel; the bar entry does too.
        if (!intent.open) clearFieldFailures(ctx.messageCenter, intent.chatId);
        return;
      },
      "chat/open-inactivity-settings": () => {
        if (ctx.deps.openInactivitySettings === undefined) {
          ctx.deps.log.warn("panel: inactivity settings surface unavailable");
          return;
        }
        ctx.deps.openInactivitySettings();
        return;
      },
      "chat/reconnect": async (intent) => {
        // The same-chat restore through the application service's guarded
        // reconnect — never a VSIX teardown, never a fresh context. A
        // consent-required refusal runs the consent flow for the current
        // definition; once granted the same chat reconnects. Any failure is
        // one visible notice.
        const outcome = await reconnectWithConsent(
          ctx.deps.chatService,
          intent.chatId,
          (entry) => ctx.requestReconnectConsent(entry),
        );
        const notice = reconnectFailedNotice(outcome, intent.chatId);
        if (notice !== undefined) ctx.post(notice);
        return;
      },
  };
}
