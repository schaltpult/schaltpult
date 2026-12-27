// 8E2: the turn-cancel, health and recovery handlers out of
// attachView. The moved bodies are the pre-extraction text; only closure
// access became `ctx.*`. `launchRefusalOf` moves with its only callers. The 8C
// recovery confirmations and the per-connection restart lease are read and
// written through `ctx.state`. No module-scope mutable state.

import type { ServerFrame } from "../../wire/standaloneFrames.js";
import {
  armRestartGuarded,
  cancelCapturedTurn,
  cancelLiveTurn,
  confirmReplacement,
  dismissTurnHealth,
  newSessionStaleNotice,
  restartRefusedNotice,
  reconnectFailedNotice,
  replacementOutcomeNotice,
  restartConfirmNotice,
  retryFailedNotice,
  moveReplacementDraft,
  mayPresentCompletedChat,
  startReplacementSession,
} from "../../application/chatCommands.js";
import { reconnectWithConsent } from "../../application/chatService.js";
import type { ChatApplication } from "../../application/chatApplication.js";
import type { CatalogEntry } from "../../discovery/catalog.js";
import type { ConversationRecovery } from "../../host/conversationRecovery.js";
import { errorMessage } from "../../util/errorMessage.js";
import { noticeFrame } from "../../messages/noticeFrames.js";
import type { HostMessage } from "../../wire/protocol.js";
import {
  armNewSession,
  clearNewSession,
  newSessionChatIdOf,
} from "../confirmationState.js";
import type { ProjectRuntimes } from "../projects.js";
import type { ActivationPorts, ProjectRuntime } from "../projectTypes.js";
import { liveChat } from "../liveChat.js";
import type { ConsentPurpose, TabLaunch } from "../tabContext.js";
import type { TargetedOf } from "../authority/types.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";


import type { Log } from "../../util/log.js";
export const CHAT_TURN_RECOVERY_COMMANDS = [
  "chat/cancel-turn",
  "chat/cancel-load",
  "chat/dismiss-health",
  "chat/reconnect",
  "recovery/new-session",
  "recovery/new-session-confirm",
  "recovery/new-session-cancel",
  "recovery/retry",
  "recovery/restart-request",
  "recovery/restart-confirm",
  "recovery/restart-cancel",
  "overview/restart-request",
  "overview/cancel-turn",
] as const;

export type ChatTurnRecoveryCommand = (typeof CHAT_TURN_RECOVERY_COMMANDS)[number];

type ChatTurnRecoveryAuthorized = TargetedOf<ChatTurnRecoveryCommand>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type ChatTurnRecoveryHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
    readonly catalogFor: (projectId: string | undefined) => CatalogEntry[];
  };
  readonly send: (message: ServerFrame) => void;
  readonly post: (message: HostMessage) => void;
  readonly log: Log;
  readonly recoveryCtl: ConversationRecovery;
  readonly loadOverlays: ReadonlyMap<string, string>;
  postAgents(force?: boolean): void;
  postTurnHealthNow(chatId: string): void;
  postRecovery(chatId: string): void;
  postRestart(chatId: string): void;
  showConsentCard(runtime: ProjectRuntime, entry: CatalogEntry, purpose: ConsentPurpose): void;
  setLoadOverlayState(chatId: string, up: boolean, label?: string): void;
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  requestReconnectConsent(runtime: ProjectRuntime, entry: CatalogEntry, chatId: string): Promise<boolean>;
  /** True when the tab is away: it learns the outcome when it returns. */
  recordLaunchOutcome(launch: TabLaunch, outcome: NonNullable<TabLaunch["outcome"]>): boolean;
  activationPorts(runtime: ProjectRuntime): ActivationPorts;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
  readonly state: Pick<ConnectionState, "recoveryConfirmations" | "restartRefusalPosted" | "view" | "focusedChatId" | "context" | "viewContext" | "lease" | "launchingChatId">;
} & Pick<ConnectionAccess, "runSafely" | "authorizedRuntime" | "pendingRuntime" | "entryOf" | "viewportExtras">;

export type ChatTurnRecoveryHandlers = {
  /** `envelope` is read only by chat/cancel-turn (its captured generation). */
  handle(authorized: ChatTurnRecoveryAuthorized, envelope: Record<string, unknown>): void;
};

export function createChatTurnRecoveryHandlers(ctx: ChatTurnRecoveryHandlersCtx): ChatTurnRecoveryHandlers {
  /** Arm the restart lease under the shared launch-authority pre-check; a
   * refusal posts the one notice. The confirm-time reconnect stays authoritative. */
  function armRestart(chatId: string): boolean {
    const runtime = ctx.pendingRuntime();
    const entry = runtime?.application()?.registry.get(chatId);
    return armRestartGuarded(
      chatId,
      entry,
      runtime === undefined ? undefined : { catalog: runtime.catalog(), consent: runtime.consent },
      {
        postRefusal: refusal => ctx.post(restartRefusedNotice(refusal, chatId)),
        requestRestart: target => ctx.recoveryCtl.requestRestart(target),
      },
    );
  }

  /** `recovery/new-session-confirm`: the one path to a fresh context after an armed confirmation. */
  function confirmNewSession(authorized: ChatTurnRecoveryAuthorized): void {
    // The ONE path to a fresh context. Same agent and
    // directory as the presented chat; the unsent draft moves only after
    // the host confirms a DIFFERENT chat started; the old chat remains.
    const chatId = authorized.target.chatId;
    const runtime = ctx.authorizedRuntime(authorized.target.projectId);
    const application = runtime.application();
    const entry = ctx.entryOf(chatId);
    const armed = newSessionChatIdOf(ctx.state.recoveryConfirmations);
    ctx.state.recoveryConfirmations = clearNewSession(ctx.state.recoveryConfirmations);
    const confirmed = confirmReplacement(armed, chatId, entry?.chat);
    if (!confirmed.valid || application === undefined || entry === undefined) {
      ctx.send(newSessionStaleNotice(chatId));
      if (application !== undefined && entry !== undefined) ctx.postRecovery(chatId);
      return;
    }
    const agentDefinition = ctx.deps.catalogFor(runtime.projectId).find(candidate => candidate.name === entry.agentName);
    if (agentDefinition === undefined) {
      const notice = replacementOutcomeNotice({ kind: "unknown-agent" }, entry.agentName);
      if (notice !== undefined) ctx.send({ ...notice, chatId });
      ctx.postRecovery(chatId);
      return;
    }
    ctx.runSafely("recovery/new-session-confirm", (async () => {
      if (!runtime.beginLaunch(agentDefinition.name)) {
        if (ctx.state.lease !== "active") return;
        ctx.send(noticeFrame("recovery.new-session-failed", { reason: `${agentDefinition.agentDefinition.displayName ?? agentDefinition.name} is already starting in this project` }, { chatId, tone: "error" }));
        ctx.postRecovery(chatId);
        return;
      }
      const launch: TabLaunch = { agentName: agentDefinition.name, sourceChatId: chatId };
      const tabContext = ctx.state.context;
      if (tabContext !== undefined) tabContext.launch = launch;
      // The registration shows the new chat before its start settles. When that start
      // fails, the chat is gone: go back to the source chat, unless the user moved on.
      const returnToSource = (): void => {
        const application = runtime.application();
        if (launch.chatId === undefined || application?.registry.get(chatId) === undefined) return;
        const { view, focusedChatId } = ctx.state;
        const onEndedLaunch = focusedChatId === launch.chatId || (view === "welcome" && focusedChatId === "");
        if (onEndedLaunch) ctx.presentLiveChat(runtime, application, chatId);
      };
      try {
        const { application: activated } = runtime.activate(ctx.activationPorts(runtime));
        ctx.ensureFactsSubscribed(runtime, activated);
        ctx.ensureAuthSubscribed(runtime);
        const outcome = await startReplacementSession(activated.service, agentDefinition, { chatId, cwd: entry.cwd });
        if (outcome.kind !== "started") {
          const notice = replacementOutcomeNotice(outcome, agentDefinition.name);
          if (notice !== undefined) ctx.recordLaunchOutcome(launch, { kind: "failed", notice: { ...notice, chatId } });
          if (ctx.state.lease === "active") {
            returnToSource();
            if (notice !== undefined) ctx.send({ ...notice, chatId });
            ctx.postRecovery(chatId);
            if (outcome.kind === "consent-required") {
              ctx.showConsentCard(runtime, outcome.entry, { kind: "launch" });
            }
          }
          return;
        }
        const started = outcome.chatId;
        if (ctx.recordLaunchOutcome(launch, { kind: "started", chatId: started })) {
          const surface = tabContext?.surface;
          if (surface?.kind === "chat" && surface.chatId === started) moveReplacementDraft(ctx.state.viewContext.displayStore, chatId, started);
          return;
        }
        if (ctx.state.lease !== "active") return;
        const created = ctx.state.view === "show-chat" && ctx.state.focusedChatId === started && activated.registry.get(started) !== undefined;
        if (!created) return;
        // Transfer exactly once, after the host confirmed the new chat.
        const draft = moveReplacementDraft(ctx.state.viewContext.displayStore, chatId, started);
        if (draft === undefined) return;
        ctx.send({ t: "tab/restore", chatId: started, draft, draftRevision: ctx.state.viewContext.displayStore.draftRevisionOf(started), ...ctx.viewportExtras(started) });
      } catch (error) {
        const notice = noticeFrame("recovery.new-session-failed", { reason: errorMessage(error) }, { chatId, tone: "error" });
        ctx.recordLaunchOutcome(launch, { kind: "failed", notice });
        if (ctx.state.lease === "active") {
          returnToSource();
          ctx.send(notice);
          ctx.postRecovery(chatId);
        }
      } finally {
        const currentContext = ctx.state.context;
        if (ctx.state.lease === "active" && currentContext !== undefined && currentContext.launch === launch) currentContext.launch = undefined;
        // Settled: a later end of the new chat is a stop, not a failed launch.
        if (launch.chatId !== undefined && ctx.state.launchingChatId === launch.chatId) ctx.state.launchingChatId = undefined;
        runtime.endLaunch(agentDefinition.name);
      }
    })());
    return;
  }

  function handle(authorized: ChatTurnRecoveryAuthorized, envelope: Record<string, unknown>): void {
    switch (authorized.command) {
      case "chat/cancel-turn":
      {
        // Resolve strictly through the owning aggregate's
        // guarded cancel — the captured identity was just revalidated against
        // live truth; a raced retirement is a logged no-op, zero RPC effects.
        const runtime = ctx.authorizedRuntime(authorized.target.projectId);
        const chat = runtime.application()?.registry.get(authorized.target.chatId)?.chat;
        const generation = envelope.generation;
        const cancel = chat ? cancelCapturedTurn(chat, {
          generation: typeof generation === "number" ? generation : undefined,
          turnToken: authorized.target.turnToken,
        }) : undefined;
        if (cancel?.acted !== true) { ctx.log.warn("channel: chat/cancel-turn for an unknown chat"); return; }
        ctx.runSafely("chat/cancel-turn", cancel.accepted
          .then(accepted => { if (!accepted) ctx.log.warn("channel: cancel-turn ignored — the captured turn is no longer current"); }));
        return;
      }
      case "chat/cancel-load": {
        // The shared validator already required THIS
        // connection's overlay for exactly this chat; the map is re-read here
        // so a settled or foreign cancel mutates nothing.
        const target = authorized.target;
        const chat = liveChat(ctx.deps.projects, target.projectId, target.chatId);
        if (chat === undefined || !ctx.loadOverlays.has(target.chatId)) {
          ctx.postAgents(true);
          return;
        }
        chat.cancelLoad();
        return;
      }
      case "chat/dismiss-health": {
        // The aggregate is the only dismissal authority; the reply
        // always carries the current fact, so an optimistic hide is corrected.
        const target = authorized.target;
        const chat = liveChat(ctx.deps.projects, target.projectId, target.chatId);
        if (chat === undefined) return;
        dismissTurnHealth(chat, authorized.payload);
        ctx.postTurnHealthNow(target.chatId);
        return;
      }
      case "chat/reconnect": {
        // The same-chat restore through the application
        // service's guarded reconnect — never a VSIX teardown, never a fresh
        // context. A consent-required refusal shows the consent card for the
        // current definition; once granted the same chat reconnects. Any other
        // refusal is one visible notice and spawns nothing.
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const application = runtime.application();
        if (application === undefined) { ctx.log.warn("channel: chat/reconnect for an inactive project"); return; }
        ctx.runSafely("chat/reconnect", (async () => {
          const outcome = await reconnectWithConsent(
            application.service,
            target.chatId,
            (entry) => ctx.requestReconnectConsent(runtime, entry, target.chatId),
          );
          const notice = reconnectFailedNotice(outcome, target.chatId);
          if (notice !== undefined && ctx.state.lease === "active") ctx.post(notice);
        })());
        return;
      }
      case "recovery/new-session": {
        // Arm the host-owned confirmation. Nothing is
        // created until the explicit in-chat confirm.
        const chatId = authorized.target.chatId;
        ctx.state.recoveryConfirmations = armNewSession(ctx.state.recoveryConfirmations, chatId);
        ctx.postRecovery(chatId);
        return;
      }
      case "recovery/new-session-confirm":
        confirmNewSession(authorized);
        return;
      case "recovery/new-session-cancel": {
        ctx.state.recoveryConfirmations = clearNewSession(ctx.state.recoveryConfirmations);
        ctx.postRecovery(authorized.target.chatId);
        return;
      }
      case "recovery/retry": {
        // Re-run the retained establishment; never session/new and
        // never a prompt replay. A rejection is a notice, not a dead server.
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const application = runtime.application();
        const entry = application?.registry.get(target.chatId);
        const chat = entry?.chat;
        if (entry === undefined || chat === undefined || application === undefined) {
          ctx.log.warn("channel: recovery/retry for an unknown chat");
          return;
        }
        ctx.runSafely("recovery/retry", (async () => {
          const label = chat.sessionTitle() ?? entry.agentName;
          ctx.setLoadOverlayState(target.chatId, true, label);
          try {
            await chat.retryEstablishment();
          } catch (error) {
            if (ctx.state.lease === "active") ctx.post({ ...retryFailedNotice(error), chatId: target.chatId });
          }
          ctx.setLoadOverlayState(target.chatId, false);
          const selection = ctx.state.viewContext.selection();
          const selectedChatId = selection.kind === "chat" ? selection.chatId : undefined;
          const selectedChildId = selection.kind === "chat" ? selection.childId : undefined;
          if (mayPresentCompletedChat(selectedChatId, target.chatId, selectedChildId)) {
            ctx.presentLiveChat(runtime, application, target.chatId);
          }
        })());
        return;
      }
      case "recovery/restart-request": {
        // Arm only under current launch authority. A failed
        // pre-check posts one notice and arms nothing; confirm stays
        // authoritative because consent/agent definition may change while armed.
        const chatId = authorized.target.chatId;
        if (!armRestart(chatId)) return;
        ctx.state.restartRefusalPosted = false;
        ctx.postRestart(chatId);
        return;
      }
      case "recovery/restart-confirm": {
        // Consume this connection's captured lease; a stale
        // confirmation has no effect and yields exactly one warning notice.
        const chatId = authorized.target.chatId;
        const refusalBefore = ctx.state.restartRefusalPosted;
        ctx.state.restartRefusalPosted = false;
        ctx.runSafely("recovery/restart-confirm", (async () => {
          const outcome = await ctx.recoveryCtl.confirmRestart(chatId);
          if (ctx.state.lease !== "active") return;
          if (outcome === "stale") {
            // The restart port already posted a refusal verbatim; never add
            // a second notice for the same activation.
            const notice = restartConfirmNotice(outcome, refusalBefore || ctx.state.restartRefusalPosted);
            if (notice !== undefined) ctx.post({ ...notice, chatId });
            ctx.state.restartRefusalPosted = false;
            ctx.postRestart(chatId);
            return;
          }
          ctx.state.restartRefusalPosted = false;
          ctx.postRestart(chatId);
        })());
        return;
      }
      case "recovery/restart-cancel": {
        ctx.recoveryCtl.cancelRestart(authorized.target.chatId);
        ctx.state.restartRefusalPosted = false;
        ctx.postRestart(authorized.target.chatId);
        return;
      }
      case "overview/restart-request": {
        // Arm, then present BEFORE posting the restart so
        // the confirmation always lands in the Chat transcript.
        const target = authorized.target;
        const runtime = ctx.authorizedRuntime(target.projectId);
        const application = runtime.application();
        if (application === undefined || application.registry.get(target.chatId) === undefined) {
          ctx.log.warn("channel: overview/restart-request for an unknown chat");
          return;
        }
        if (!armRestart(target.chatId)) return;
        ctx.state.restartRefusalPosted = false;
        if (ctx.state.view !== "show-chat" || ctx.state.focusedChatId !== target.chatId) {
          ctx.presentLiveChat(runtime, application, target.chatId);
        }
        ctx.postRestart(target.chatId);
        return;
      }
      case "overview/cancel-turn": {
        // Capture the live turn identity host-side and use the
        // aggregate's guarded cancellation. No active turn is a logged no-op
        // (never the "unhandled panel command" throw).
        const target = authorized.target;
        const chat = liveChat(ctx.deps.projects, target.projectId, target.chatId);
        if (chat === undefined) { ctx.log.warn("channel: overview/cancel-turn for an unknown chat"); return; }
        const cancel = cancelLiveTurn(chat);
        if (!cancel.acted) {
          ctx.log.warn("channel: overview/cancel-turn ignored — no active turn");
          return;
        }
        ctx.runSafely("overview/cancel-turn", cancel.accepted
          .then(accepted => { if (!accepted) ctx.log.warn("channel: overview/cancel-turn ignored — the captured turn is no longer current"); }));
        return;
      }
    }
  }
  return { handle };
}
