// The panel's chat start flow out of createPanel: consent cards, the
// service-launched chat, reconnect consent and the saved-session reopen paths.
// The chat-id counter lives here (its only writer is nextChatId); the
// navigation epoch is read live through getFlow so a newer host transition
// still wins after an await.

import type { PanelDeps } from "./panelTypes.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { OpenSessionOutcome } from "../application/chatService.js";
import type { ConsentContinuation, LaunchState } from "./panelTypes.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { PanelNoticePort } from "./panelNotices.js";
import type { FlowTransition, PanelFlowState } from "../wire/panelState.js";
import type { HostMessage } from "../wire/protocol.js";
import type { PanelViewName } from "../wire/intentValidator.js";
import { consentViewFrame } from "../host/consentView.js";
import { decideLaunch, missingAgentDefinitionNotice, reconnectConsentDecision } from "../application/chatCommands.js";
import { openSessionOutcomeEffects } from "../sessionTree/openSession.js";
import { errorMessage } from "../util/errorMessage.js";
import { secretRedactor } from "../util/secretRedactor.js";

export type PanelChatStartCtx = {
  readonly deps: PanelDeps;
  readonly launch: LaunchState;
  readonly coordinator: OverviewCoordinator;
  readonly notices: PanelNoticePort;
  /** The live flow (createPanel reassigns it on every transition). */
  getFlow(): PanelFlowState;
  applyFlow(transition: FlowTransition, expectEpoch?: number): boolean;
  post(frame: HostMessage): void;
  ui(): { view: PanelViewName; chatId: string };
  focusedChatId(): string;
  showWelcome(): void;
};

export function createPanelChatStart(ctx: PanelChatStartCtx) {
  const {
    deps, launch, coordinator, notices, getFlow, applyFlow, post, ui, focusedChatId, showWelcome,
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

  async function startChat(entry: CatalogEntry, cwdDir?: string): Promise<void> {
    applyFlow({ t: "transitioning" });
    const e0 = getFlow().epoch;
    const outcome = await deps.chatService.startConversation(
      entry,
      {
        ...(cwdDir !== undefined ? { cwdDir } : {}),
        guard: () => getFlow().epoch === e0, // a newer host transition wins — abandon
      },
    );
    switch (outcome.status) {
      case "started":
        return; // chatRegistered already focused synchronously
      case "consent-required":
        if (getFlow().epoch === e0) await beginChat(outcome.entry, cwdDir);
        return;
      case "cancelled": // Dialog cancel aborts chat creation
      case "unknown-agent":
        if (getFlow().epoch === e0) showWelcome();
        return;
      case "stale":
        return;
      case "failed":
        deps.log.debug(`panel: chat start failed: ${secretRedactor(entry.agentDefinition)(errorMessage(outcome.error))}`);
        presentFailedChat(outcome.chatId);
        return;
    }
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
        const agentDefinition = deps.catalog().find(entry => entry.name === ref?.agentName)?.agentDefinition ?? {};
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


  return { beginChat, requestReconnectConsent, startChat, openExistingSession, presentOpenSessionOutcome };
}
