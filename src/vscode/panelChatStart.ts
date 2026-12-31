// The panel's chat start flow out of createPanel: consent cards, the
// service-launched chat, reconnect consent and the saved-session reopen paths.
// The chat-id counter lives here (its only writer is nextChatId); the
// navigation epoch is read live through the panel host so a newer transition
// still wins after an await.

import type { PanelHost } from "./panelTypes.js";
import { entryFor, type CatalogEntry } from "../discovery/catalog.js";
import type { OpenSessionOutcome } from "../application/chatService.js";
import type { ConsentContinuation, ContinueContinuation, LaunchState } from "./panelTypes.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { PanelNoticePort } from "./panelNotices.js";
import { consentViewFrame } from "../host/consentView.js";
import { decideLaunch, missingAgentDefinitionNotice, reconnectConsentDecision } from "../application/chatCommands.js";
import {
  continueStartFailure,
  raiseContinueProblem,
} from "../application/continueWith.js";
import { CONTINUE_TEXT_LIMIT, joinContinueDraft } from "../domain/continueWith.js";
import { messageText } from "../messages/catalog.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { ChatDisplayStore } from "../wire/panelState.js";
import { openSessionOutcomeEffects } from "../sessionTree/openSession.js";
import { errorMessage } from "../util/errorMessage.js";
import { secretRedactor } from "../util/secretRedactor.js";

type PanelChatStartCtx = Pick<
  PanelHost,
  "deps" | "flow" | "applyFlow" | "post" | "ui" | "focusedChatId" | "focusChat" | "showWelcome"
> & {
  readonly launch: LaunchState;
  readonly coordinator: OverviewCoordinator;
  readonly notices: PanelNoticePort;
  readonly messageCenter: MessageCenter;
  readonly display: ChatDisplayStore;
};

export function createPanelChatStart(ctx: PanelChatStartCtx) {
  const {
    deps, launch, coordinator, notices, flow, applyFlow, post, ui, focusedChatId, focusChat, showWelcome,
    messageCenter, display,
  } = ctx;

  let chatCounter = 0;

  // --- Chat start flow: consent → cwd → registry start. ---

  const nextChatId = () => `chat-${Date.now().toString(36)}-${++chatCounter}`;

  /** Cover the view with the consent card for the current definition,
   * remembering what a durable grant resumes. */
  function showConsent(entry: CatalogEntry, continuation: ConsentContinuation): void {
    if (launch.pendingContinuation?.kind === "reconnect") launch.pendingContinuation.answer(false);
    launch.pendingEntry = entry;
    launch.pendingContinuation = continuation;
    const pendingChatId = nextChatId();
    applyFlow({
      t: "cover-consent",
      pendingChatId,
      // The focused chat keeps registry focus and keeps running while the
      // consent workflow covers the view (separate facts).
      coveredChatId: focusedChatId(),
    });
    post(consentViewFrame({
      chatId: pendingChatId,
      agentName: entry.name,
      displayName: entry.agentDefinition.displayName ?? entry.name,
      agentDefinition: entry.agentDefinition,
    }));
  }

  async function beginChat(entry: CatalogEntry, cwdDir?: string): Promise<void> {
    const decision = decideLaunch(deps.catalog(), deps.consent, entry.name);
    if (decision.kind === "unknown-agent") {
      const notice = missingAgentDefinitionNotice(entry.name);
      notices.notify(notice.code, notice.params);
      showWelcome();
      return;
    }
    entry = decision.entry;
    if (decision.kind === "consent-required") {
      showConsent(entry, { kind: "start", cwdDir });
      return;
    }
    await startChat(entry, cwdDir);
  }

  /** Continue with another agent: consent first when the other definition is not granted. */
  async function continueWith(entry: CatalogEntry, continuation: ContinueContinuation): Promise<void> {
    const decision = decideLaunch(deps.catalog(), deps.consent, entry.name);
    if (decision.kind === "unknown-agent") {
      const notice = missingAgentDefinitionNotice(entry.name);
      raiseContinueProblem(messageCenter, continuation.sourceChatId, {
        code: notice.code,
        params: notice.params,
        text: messageText("configuration.missing-agent-definition", notice.params),
      }, { log: line => deps.log.warn(`panel: ${line}`) });
      restoreSource(continuation.sourceChatId);
      return;
    }
    if (decision.kind === "consent-required") {
      showConsent(decision.entry, continuation);
      return;
    }
    await startChat(decision.entry, continuation.cwdDir, continuation);
  }

  /** The consent request a same-chat reconnect hands to the shared hook:
   * shows the consent card for the current definition and resolves true only
   * after a durable grant. Nothing to consent to resolves true so the retry
   * reports the authoritative refusal. */
  function requestReconnectConsent(entry: CatalogEntry): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const decision = reconnectConsentDecision(deps.catalog(), deps.consent, entry.name);
      if (decision.kind === "skip") {
        resolve(true);
        return;
      }
      showConsent(decision.entry, {
        kind: "reconnect",
        coveredChatId: focusedChatId(),
        answer: resolve,
      });
    });
  }

  async function startChat(entry: CatalogEntry, cwdDir?: string, continuation?: ContinueContinuation): Promise<void> {
    applyFlow({ t: "transitioning" });
    const e0 = flow().epoch;
    const outcome = await deps.chatService.startConversation(
      entry,
      {
        ...(cwdDir !== undefined ? { cwdDir } : {}),
        guard: () => flow().epoch === e0, // a newer host transition wins — abandon
      },
    );
    switch (outcome.status) {
      case "started":
        if (continuation !== undefined) applyContinueDraft(outcome.chatId, continuation);
        return; // chatRegistered already focused synchronously
      case "consent-required":
        if (flow().epoch === e0) {
          if (continuation !== undefined) showConsent(outcome.entry, continuation);
          else await beginChat(outcome.entry, cwdDir);
        }
        return;
      case "cancelled": // Dialog cancel aborts chat creation
        if (flow().epoch === e0) {
          if (continuation !== undefined) restoreSource(continuation.sourceChatId);
          else showWelcome();
        }
        return;
      case "unknown-agent":
        if (flow().epoch === e0) {
          if (continuation !== undefined) {
            const notice = missingAgentDefinitionNotice(entry.name);
            raiseContinueProblem(messageCenter, continuation.sourceChatId, {
              code: notice.code,
              params: notice.params,
              text: messageText("configuration.missing-agent-definition", notice.params),
            }, { log: line => deps.log.warn(`panel: ${line}`) });
            restoreSource(continuation.sourceChatId);
          } else {
            showWelcome();
          }
        }
        return;
      case "stale":
        return;
      case "failed":
        {
          const reason = secretRedactor(entry.agentDefinition)(errorMessage(outcome.error));
          deps.log.debug(`panel: chat start failed: ${reason}`);
          if (continuation !== undefined) {
            raiseContinueProblem(messageCenter, continuation.sourceChatId, continueStartFailure(reason), {
              log: line => deps.log.warn(`panel: ${line}`),
            });
            if (ownedByAttempt(outcome.chatId)) restoreSource(continuation.sourceChatId);
          } else {
            presentFailedChat(outcome.chatId);
          }
        }
        return;
    }
  }

  /** The failed new chat still owns the view (the user did not move on). */
  function ownedByAttempt(failedChatId: string | undefined): boolean {
    return ui().view === "transitioning"
      || (failedChatId !== undefined && ui().view === "show-chat" && ui().chatId === failedChatId);
  }

  /** Join the continue text before the new chat's draft. */
  function applyContinueDraft(chatId: string, continuation: ContinueContinuation): void {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return;
    const joined = joinContinueDraft(continuation.text, display.draftOf(chatId));
    if (!joined.joined) {
      entry.chat.appendNotice(messageText("continue.draft-exists", { limit: joined.limit }), "warning");
      return;
    }
    display.setDraft(chatId, joined.text);
    if (continuation.cut) entry.chat.appendNotice(messageText("continue.cut", { limit: CONTINUE_TEXT_LIMIT }), "warning");
    if (focusedChatId() === chatId) post({ t: "draft-recovered", chatId, text: continuation.text, source: "continue" });
  }

  function restoreSource(chatId: string): void {
    if (deps.registry.get(chatId) !== undefined) focusChat(chatId);
    else showWelcome();
  }

  /** A start/open failure cleaned the chat up service-side; leave the view
   * usable when the failed chat still owns it. */
  function presentFailedChat(chatId: string | undefined): void {
    if (
      chatId !== undefined &&
      deps.registry.get(chatId) === undefined &&
      (ui().view === "transitioning" ||
        (ui().view === "show-chat" && ui().chatId === chatId))
    ) {
      showWelcome();
    }
  }


  /** The tree-driven reopen flow. The service
   * owns the reservation/open; the panel presents the outcome. */
  async function openExistingSession(ref: {
    agentName: string;
    cwd: string;
    sessionId: string;
    label?: string;
    via: "load" | "resume" | "none";
  }): Promise<void> {
    presentOpenSessionOutcome(
      await deps.chatService.openSession(ref),
      ref,
    );
  }

  /** Presentation of an application open outcome (tree row or panel). */
  function presentOpenSessionOutcome(outcome: OpenSessionOutcome, ref?: {
    agentName: string;
    cwd: string;
    sessionId: string;
    label?: string;
    via: "load" | "resume" | "none";
  }): void {
    switch (outcome.status) {
      case "focused": // one tab, one process — even running or crashed
      case "opened":
      case "kept":
        // Generation-guarded — a newer user selection made while
        // the open was settling survives; the card still updates.
        coordinator.completeActivation(outcome.chatId);
        return;
      case "unsupported":
        // Visibly non-openable — no chat is started.
        {
          const key = openSessionOutcomeEffects({ kind: "outcome", status: "unsupported" }).noticeKey;
          if (key !== undefined) notices.notify(key);
        }
        return;
      case "consent-required":
        if (ref === undefined) {
          void beginChat(outcome.entry);
          return;
        }
        {
          const decision = decideLaunch(deps.catalog(), deps.consent, outcome.entry.name);
          if (decision.kind === "unknown-agent") return;
          if (decision.kind === "consent-required") {
            showConsent(decision.entry, { kind: "reopen", ref });
            return;
          }
          void openExistingSession(ref);
          return;
        }
      case "unknown-agent": {
        const key = openSessionOutcomeEffects({ kind: "outcome", status: "unknown-agent" }).noticeKey;
        if (key !== undefined) notices.notify(key);
        return;
      }
      case "failed": {
        const key = openSessionOutcomeEffects({
          kind: "outcome",
          status: "failed",
          ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        }).noticeKey;
        if (key !== undefined) notices.notify(key);
        const agentDefinition = (ref === undefined ? undefined : entryFor(deps.catalog(), ref.agentName))?.agentDefinition ?? {};
        deps.log.debug(
          `panel: session reopen failed for ${ref?.sessionId ?? "(unknown)"}: ${secretRedactor(agentDefinition)(errorMessage(outcome.error))}`,
        );
        // The service retired the failed chat; if it owned the view, fall
        // back to welcome (closed events usually get here first).
        if (deps.registry.all().length === 0 && ui().view === "show-chat" && !deps.registry.get(ui().chatId)) {
          showWelcome();
        }
        return;
      }
    }
  }


  return { beginChat, continueWith, requestReconnectConsent, startChat, openExistingSession, presentOpenSessionOutcome };
}
