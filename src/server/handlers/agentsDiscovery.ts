// 8E3: the per-connection Agents discovery handlers out of attachView.
// The moved bodies are the pre-extraction text; only closure access became
// `ctx.*`. `openSavedSession` moves with its only caller; the per-connection
// `agentsSession`, overlay maps and facts/auth subscriptions stay on the
// connection. No module-scope mutable state.

import type { ServerFrame } from "../../wire/standaloneFrames.js";
import type { ChatApplication } from "../../application/chatApplication.js";
import type { HostMessage } from "../../wire/protocol.js";
import { noticeFrame } from "../../messages/noticeFrames.js";
import { forkChat, mayPresentCompletedChat, rewindChat } from "../../application/chatCommands.js";
import type { Log } from "../../util/log.js";
import type { AgentsSession } from "../agentsSession.js";
import { AGENTS_STATUS_TEXT } from "../agentsCopy.js";
import { hostStatusSink } from "../../messages/deliveryMessages.js";
import type { ProjectRuntimes } from "../projects.js";
import type { ActivationPorts } from "../projectTypes.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";
import { openSessionOutcomeEffects, type OpenSessionMessageKey } from "../../sessionTree/openSession.js";


export const AGENTS_DISCOVERY_COMMANDS = [
  "agents/toggle-expand",
  "agents/refresh",
  "agents/load-more",
  "agents/retry",
  "agents/consent",
  "agents/authenticate",
  "agents/copy-result",
  "agents/forget-session",
  "agents/delete-session",
  "agents/open-session",
  // Not an Agents row, but the same open flow: overlay, presentation, activation.
  "chat/fork",
  "chat/rewind",
] as const;

export type AgentsDiscoveryCommand = (typeof AGENTS_DISCOVERY_COMMANDS)[number];

type AgentsDiscoveryAuthorized = AuthorizedOf<AgentsDiscoveryCommand>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type AgentsDiscoveryHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
  };
  readonly agentsSession: AgentsSession;
  readonly log: Log;
  /** The title this tab shows for a chat (a rename outranks the session title). */
  titleOf(chatId: string): string | undefined;
  readonly send: (message: ServerFrame) => void;
  readonly post: (message: HostMessage) => void;
  readonly loadOverlays: Map<string, string>;
  readonly seenOpenInFlight: Set<string>;
  /** 4G: this connection's tab id (the unsupported-open sentence is its answer). */
  readonly tabId: string;
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  postAgents(force?: boolean): void;
  activationPorts(runtime: ProjectRuntime): ActivationPorts;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
  readonly state: Pick<ConnectionState, "view" | "focusedChatId" | "viewContext" | "lease" | "browsing">;
} & Pick<ConnectionAccess, "runSafely" | "centerOf" | "viewportExtras">;

export type AgentsDiscoveryHandlers = {
  handle(authorized: AgentsDiscoveryAuthorized): void;
};

export function createAgentsDiscoveryHandlers(ctx: AgentsDiscoveryHandlersCtx): AgentsDiscoveryHandlers {
  /** Show an opened session; a connection that only browses the project tells
   * its client where the chat is, and the client goes there. */
  function presentOpened(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void {
    if (ctx.state.browsing) ctx.post({ t: "agents/opened", projectId: runtime.projectId, chatId });
    else ctx.presentLiveChat(runtime, application, chatId);
  }

  /** The shared effects' row status, written through the Agents session. */
  function noteOutcomeStatus(agentName: string, effects: ReturnType<typeof openSessionOutcomeEffects>): void {
    if (effects.rowStatus !== undefined) ctx.agentsSession.noteStatus(agentName, AGENTS_STATUS_TEXT[effects.rowStatus]);
  }

  /** The shared catalogue notice, raised at the project center for this tab. */
  function raiseNotice(projectId: string, key: OpenSessionMessageKey, everyTab = false): void {
    const center = ctx.centerOf(projectId);
    if (center === undefined) return;
    hostStatusSink(center).raise(key, { kind: "project", projectId }, undefined, everyTab ? {} : { targetTabId: ctx.tabId });
  }

  async function openSavedSession(projectId: string, agentName: string, cwd: string, sessionId: string): Promise<void> {
    const runtime = ctx.deps.projects.get(projectId);
    if (runtime === undefined) {
      noteOutcomeStatus(agentName, openSessionOutcomeEffects({ kind: "outcome", status: "unknown-agent" }));
      return;
    }
    const target = ctx.agentsSession.openTarget(agentName, cwd, sessionId);
    if (target === undefined) {
      noteOutcomeStatus(agentName, openSessionOutcomeEffects({ kind: "refusal", reason: "stale" }));
      return;
    }
    if (target.kind === "refuse") {
      const effects = openSessionOutcomeEffects({
        kind: "refusal",
        reason: target.reason,
        ...(target.reason === "consent-revoked" ? { entry: target.entry } : {}),
      });
      noteOutcomeStatus(agentName, effects);
      if (target.reason === "list-only" && effects.noticeKey !== undefined) raiseNotice(projectId, effects.noticeKey);
      return;
    }
    const { application } = runtime.activate(ctx.activationPorts(runtime));
    ctx.ensureFactsSubscribed(runtime, application);
    ctx.ensureAuthSubscribed(runtime);
    const label = target.label;
    const selectedTarget = (): { chatId: string; childId?: string } | undefined => {
      const selection = ctx.state.viewContext.selection();
      return selection.kind === "chat"
        ? { chatId: selection.chatId, ...(selection.childId === undefined ? {} : { childId: selection.childId }) }
        : undefined;
    };
    const selectedAtClick = selectedTarget();
    let openingChatId: string | undefined;
    let outcome: Awaited<ReturnType<typeof application.service.openSession>>;
    try {
      outcome = await application.service.openSession({
        agentName,
        cwd,
        sessionId,
        label,
        via: target.via,
        onRegistered: chatId => {
          openingChatId = chatId;
          ctx.loadOverlays.set(chatId, label);
          presentOpened(runtime, application, chatId);
        },
        onOverlay: (chatId, up) => {
          if (up) ctx.loadOverlays.set(chatId, label);
          else {
            ctx.loadOverlays.delete(chatId);
            ctx.seenOpenInFlight.delete(chatId);
          }
          ctx.post({ t: "load/overlay", chatId, up, label: up ? label : null });
        },
      });
    } finally {
      // Every path lifts this tab's overlay, even one where the service
      // short-circuited before its own down transition.
      if (openingChatId !== undefined && ctx.loadOverlays.delete(openingChatId)) {
        ctx.seenOpenInFlight.delete(openingChatId);
        ctx.post({ t: "load/overlay", chatId: openingChatId, up: false, label: null });
      }
    }
    const present = (chatId: string): void => {
      const selected = selectedTarget();
      // An already open session never registers a chat here: the click itself
      // selects it, unless the user picked another chat or view since.
      const unmoved = openingChatId === undefined
        && selected?.chatId === selectedAtClick?.chatId
        && selected?.childId === selectedAtClick?.childId;
      // A client that browses was told at registration, and may have stayed.
      const told = ctx.state.browsing && openingChatId === chatId;
      if (
        !told &&
        (unmoved || mayPresentCompletedChat(selected?.chatId, chatId, selected?.childId)) &&
        !(ctx.state.view === "show-chat" && ctx.state.focusedChatId === chatId) &&
        application.registry.get(chatId) !== undefined
      ) {
        presentOpened(runtime, application, chatId);
      }
      ctx.postAgents();
    };
    switch (outcome.status) {
      case "opened":
      case "focused":
      case "kept":
        present(outcome.chatId);
        return;
      case "unsupported": {
        const effects = openSessionOutcomeEffects({ kind: "outcome", status: "unsupported" });
        noteOutcomeStatus(agentName, effects);
        if (effects.noticeKey !== undefined) raiseNotice(projectId, effects.noticeKey);
        return;
      }
      case "unknown-agent":
        noteOutcomeStatus(agentName, openSessionOutcomeEffects({ kind: "outcome", status: "unknown-agent" }));
        return;
      case "consent-required":
        noteOutcomeStatus(agentName, openSessionOutcomeEffects({ kind: "outcome", status: "consent-required", entry: outcome.entry }));
        return;
      case "failed": {
        const effects = openSessionOutcomeEffects({
          kind: "outcome",
          status: "failed",
          ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        });
        noteOutcomeStatus(agentName, effects);
        if (effects.noticeKey !== undefined) {
          // The client that asked is in the project by now, on another connection.
          if (ctx.state.browsing) { if (openingChatId !== undefined) raiseNotice(projectId, effects.noticeKey, true); }
          else ctx.send({ ...noticeFrame(effects.noticeKey), tone: "error" });
        }
        ctx.postAgents();
        return;
      }
    }
  }

  async function forkLiveChat(projectId: string, chatId: string, rowId: string | undefined): Promise<void> {
    const runtime = ctx.deps.projects.get(projectId);
    const application = runtime?.application();
    const entry = application?.registry.get(chatId);
    if (runtime === undefined || application === undefined || entry === undefined) {
      ctx.log.warn("channel: chat/fork for an unknown chat");
      return;
    }
    const drafts = ctx.state.viewContext.displayStore;
    const result = await forkChat(application.service, drafts, {
      chatId,
      title: ctx.titleOf(chatId) ?? entry.chat.sessionTitle() ?? entry.agentName,
      ...(rowId !== undefined ? { rowId } : {}),
    }, {
      onRegistered: (opened, label) => {
        ctx.loadOverlays.set(opened, label);
        if (ctx.state.lease === "active") ctx.presentLiveChat(runtime, application, opened);
      },
      onOverlay: (opened, up, label) => {
        if (up) ctx.loadOverlays.set(opened, label);
        else {
          ctx.loadOverlays.delete(opened);
          ctx.seenOpenInFlight.delete(opened);
        }
        ctx.post({ t: "load/overlay", chatId: opened, up, label: up ? label : null });
      },
    });
    if (ctx.state.lease !== "active") return;
    if (!result.ok) {
      // A failed open closed its chat: go back to the source, where the reason is shown.
      if (application.registry.get(ctx.state.focusedChatId) === undefined && application.registry.get(chatId) !== undefined) {
        ctx.presentLiveChat(runtime, application, chatId);
      }
      ctx.send(result.notice);
      ctx.postAgents();
      return;
    }
    if (result.draft !== undefined && ctx.state.view === "show-chat" && ctx.state.focusedChatId === result.chatId) {
      ctx.send({
        t: "tab/restore", chatId: result.chatId, draft: result.draft,
        draftRevision: drafts.draftRevisionOf(result.chatId), ...ctx.viewportExtras(result.chatId),
      });
    }
    ctx.postAgents();
  }

  async function rewindLiveChat(projectId: string, chatId: string, rowId: string): Promise<void> {
    const entry = ctx.deps.projects.get(projectId)?.application()?.registry.get(chatId);
    if (entry === undefined) {
      ctx.log.warn("channel: chat/rewind for an unknown chat");
      return;
    }
    const drafts = ctx.state.viewContext.displayStore;
    const result = await rewindChat(entry.chat, drafts, { chatId, rowId });
    if (ctx.state.lease !== "active") return;
    if (!result.ok) ctx.send(result.notice);
    else if (ctx.state.view === "show-chat" && ctx.state.focusedChatId === chatId) ctx.send(result.frame);
  }

  function handle(authorized: AgentsDiscoveryAuthorized): void {
    switch (authorized.command) {
      case "chat/rewind": {
        const { projectId, chatId } = authorized.target;
        ctx.runSafely("chat/rewind", rewindLiveChat(projectId, chatId, authorized.intent.rowId));
        return;
      }
      case "chat/fork": {
        const { projectId, chatId } = authorized.target;
        ctx.runSafely("chat/fork", forkLiveChat(projectId, chatId, authorized.intent.rowId));
        return;
      }
      case "agents/toggle-expand":
      case "agents/refresh":
      case "agents/load-more":
      case "agents/retry":
      case "agents/consent":
      case "agents/authenticate": {
        // The per-connection session owns slots, statuses and the
        // snapshot re-projection. The intent's agentName was membership-checked
        // by the authority chain; the operation id never crosses the wire.
        ctx.runSafely(authorized.command, ctx.agentsSession.handle(authorized.intent));
        return;
      }
      case "agents/copy-result": {
        // The page reports the clipboard outcome it observed;
        // the host echoes it as that row's one-shot status. Nothing mutates.
        const intent = authorized.intent;
        ctx.agentsSession.copyResult(intent);
        return;
      }
      case "agents/forget-session": {
        // Local metadata only. The host re-checks the
        // row's source and the entry's existence before one history.forget.
        const intent = authorized.intent;
        ctx.runSafely("agents/forget-session", ctx.agentsSession.forget(intent));
        return;
      }
      case "agents/delete-session": {
        // The host checks again that the row offers it: a chat may have opened meanwhile.
        const intent = authorized.intent;
        ctx.runSafely("agents/delete-session", ctx.agentsSession.deleteSession(intent));
        return;
      }
      case "agents/open-session": {
        // The explicit reopen. The validator matched the exact
        // current row; the host derives the method and label.
        const intent = authorized.intent;
        // An explicit action supersedes the previous copy/forget status.
        ctx.agentsSession.clearStatus(intent.agentName);
        ctx.runSafely(
          "agents/open-session",
          openSavedSession(authorized.target.projectId, intent.agentName, intent.cwd, intent.sessionId),
        );
        return;
      }
    }
  }
  return { handle };
}
