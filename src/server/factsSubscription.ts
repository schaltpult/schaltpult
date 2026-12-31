// P-5: the project-facts subscription cluster out of attachView — the per-bind
// subscriptions (`bindProjectFacts`), the fact and aggregate handler maps (N-7)
// and `ensureFactsSubscribed`. The moved bodies are the pre-extraction text; only
// closure access became `ctx.*`, `ctx.port.*` and `state.*`. The presentation
// callbacks the handlers reach are one `FactsPresentationPort`; the per-connection
// facts they read and write are the shared `ConnectionState` (`ctx.conn`), the
// subscription handles are one `FactsSubscriptionState`. No module-scope mutable state.

import type { ServerFrame } from "../wire/standaloneFrames.js";
import { cardConfirmationOf } from "../agentOverview/rootsProjection.js";
import type { ProjectRuntimes } from "./projects.js";
import type { ProjectRuntime } from "./projectTypes.js";
import type { ReceiptView } from "../application/submissionReceipts.js";
import type { SubmissionAcceptanceRecord } from "../application/submissionAcceptance.js";
import type { createChatViewPresenter } from "../presentation/chatViewPresenter.js";
import { projectQueuedPrompts, sendNowFactsOf } from "../presentation/chatSemantics.js";
import { createRestoreRollbackWatch } from "../presentation/restoreRollback.js";
import { decorateChildAppendOp } from "../presentation/childToolReceipt.js";
import type { HostMessage } from "../wire/protocol.js";
import { childNodeOf } from "../subagents/childNode.js";
import { agentDisplayName, type CatalogEntry } from "../discovery/catalog.js";
import type { ProjectFactEvent } from "../application/projectFacts.js";
import {
  type ProjectEvents,
  type ProjectTabOriginEvent,
} from "./projectEvents.js";
import type { AgentsSession } from "./agentsSession.js";
import { createRootsPresentation } from "./rootsPresentation.js";
import type { OverviewPermittedAction } from "../agentOverview/contract.js";
import type { createExpansionState, createIdleGroupExpansionState } from "../agentOverview/expansion.js";
import type { TabContext } from "./tabContext.js";
import {
  isStoppingChat,
  pendingStopChatIdOf,
} from "./stopFlowState.js";
import {
  armResync,
  clearResync,
  resyncChatIdOf,
} from "./confirmationState.js";
import type { createConversationRecovery } from "../host/conversationRecovery.js";
import type { ProjectMessageCenters } from "./messageCenters.js";
import {
  deliveryStatusKey,
  provesTurnUnderWay,
  raiseStopStopped,
  raiseStopSuccessor,
  raiseStopSuccessorLauncher,
  stopStatusKey,
} from "../messages/deliveryMessages.js";
import type { ConnectionState, OpDelivery } from "./connectionState.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { ChildPresentationState } from "./childPresentation.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { ConnectionProjections } from "./connectionProjections.js";
import { releaseConnectionState } from "./connectionRelease.js";

/** The subscription handles this cluster owns for one connection. */
export type FactsSubscriptionState = {
  readonly factsSubscriptions: Map<string, () => void>;
  /** Runtime-level chat-owned failed-work and queued-receipt seams. */
  readonly failedWorkSubscriptions: Map<string, () => void>;
  readonly receiptSubscriptions: Map<string, () => void>;
  /** This connection's project broadcast subscription (one at most). */
  projectSubscription: (() => void) | undefined;
  /** Keeps the project's runtime from being forgotten. */
  runtimeHold: (() => void) | undefined;
  titleSubscription: (() => void) | undefined;
  agentsStoresUnsubscribe: (() => void) | undefined;
};

export function createFactsSubscriptionState(): FactsSubscriptionState {
  return {
    factsSubscriptions: new Map<string, () => void>(),
    failedWorkSubscriptions: new Map<string, () => void>(),
    receiptSubscriptions: new Map<string, () => void>(),
    projectSubscription: undefined,
    runtimeHold: undefined,
    titleSubscription: undefined,
    agentsStoresUnsubscribe: undefined,
  };
}

type FactsReleaseInput = {
  factsState: FactsSubscriptionState;
  authSubscriptions: Map<string, () => void>;
  releaseBytesSubscription: () => void;
  connectionState: Parameters<typeof releaseConnectionState>[0];
  /** Supervises the async agents-session release (channel logs failures). */
  superviseRelease?: (disposed: Promise<void>) => void;
};

/** Release the connection's subscription handles in the order every teardown
 * path keeps, with the project subscription last. */
export function releaseAll(input: FactsReleaseInput): void {
  const { factsState, authSubscriptions, releaseBytesSubscription } = input;
  const supervise = input.superviseRelease ?? ((disposed: Promise<void>) => { void disposed; });
  supervise(releaseConnectionState(input.connectionState));
  factsState.runtimeHold?.();
  factsState.runtimeHold = undefined;
  factsState.agentsStoresUnsubscribe?.();
  factsState.agentsStoresUnsubscribe = undefined;
  for (const unsubscribe of factsState.factsSubscriptions.values()) unsubscribe();
  factsState.factsSubscriptions.clear();
  for (const unsubscribe of factsState.failedWorkSubscriptions.values()) unsubscribe();
  factsState.failedWorkSubscriptions.clear();
  releaseBytesSubscription();
  for (const unsubscribe of factsState.receiptSubscriptions.values()) unsubscribe();
  factsState.receiptSubscriptions.clear();
  for (const unsubscribe of authSubscriptions.values()) unsubscribe();
  authSubscriptions.clear();
  factsState.titleSubscription?.();
  factsState.titleSubscription = undefined;
  factsState.projectSubscription?.();
  factsState.projectSubscription = undefined;
}

/** Release the connection's project-scoped handles for an unbind: the project
 * subscription first, then the title and fact subscriptions. */
export function releaseForUnbind(input: FactsReleaseInput): void {
  const { factsState, authSubscriptions, releaseBytesSubscription } = input;
  const supervise = input.superviseRelease ?? ((disposed: Promise<void>) => { void disposed; });
  factsState.projectSubscription?.();
  factsState.projectSubscription = undefined;
  supervise(releaseConnectionState(input.connectionState));
  factsState.runtimeHold?.();
  factsState.runtimeHold = undefined;
  factsState.agentsStoresUnsubscribe?.();
  factsState.agentsStoresUnsubscribe = undefined;
  factsState.titleSubscription?.();
  factsState.titleSubscription = undefined;
  for (const unsubscribe of factsState.factsSubscriptions.values()) unsubscribe();
  factsState.factsSubscriptions.clear();
  for (const unsubscribe of factsState.failedWorkSubscriptions.values()) unsubscribe();
  factsState.failedWorkSubscriptions.clear();
  releaseBytesSubscription();
  for (const unsubscribe of factsState.receiptSubscriptions.values()) unsubscribe();
  factsState.receiptSubscriptions.clear();
  for (const unsubscribe of authSubscriptions.values()) unsubscribe();
  authSubscriptions.clear();
}

/** The presentation callbacks the fact handlers call. */
type FactsPresentationPort = {
  scheduleRoots(): void;
  publishRoots(): void;
  postAgents(force?: boolean): void;
  receiptOf(record: SubmissionAcceptanceRecord): ReceiptView;
  postTurnHealthNow(chatId: string): void;
  postInteractions(chatId: string, childId?: string): readonly { kind: string; requestId?: unknown }[] | undefined;
  postFailedWork(chatId: string, extra?: { live?: true; inserted?: { itemId: string; outcome: "failed" | "uncertain"; via: "queued" | "direct" } }): void;
  postQueuedPrompts(chatId: string): void;
  draftOfChat(chatId: string): { kind: "absent"; revision: number } | { kind: "present"; text: string; revision: number };
  retainPartialForms(chatId: string): void;
  representIfPresented(chatId: string): void;
  refreshFailedRetry(chatId: string): void;
  refreshAttachSupport(chatId: string): void;
  presentSuccessor(endedChatId: string, order: readonly string[], runtime: ProjectRuntime, application: ChatApplication): string | undefined;
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string, startId?: string): void;
  postStopped(chatId: string, clearedQueued?: number, clearedNext?: number): void;
  onTabOrigin(event: ProjectTabOriginEvent): void;
  noteVanishedForms(chatId: string): void;
  deliverSettledReceipt(tabContext: TabContext, receipt: ReceiptView): void;
  attachFacts(projectId: string): void;
  postDisplayedChildFacts(runtime: ProjectRuntime, application: ChatApplication, chatId: string, childId: string): void;
  handleDisplayedChildBinding(runtime: ProjectRuntime, application: ChatApplication, chatId: string, childId: string, bindingState: string | undefined): void;
  disposeChildDelivery(): void;
  readonly projections: ConnectionProjections;
} & Pick<ConnectionAccess, "statusSinkFor" | "show" | "clearDeliveryStatus">;

type FactsSubscriptionCtx = {
  readonly conn: ConnectionState;
  readonly deps: {
    readonly projects: ProjectRuntimes;
    readonly projectEvents: ProjectEvents;
    catalogFor(projectId: string | undefined): CatalogEntry[];
    readonly messages?: ProjectMessageCenters;
  };
  readonly tabId: string;
  readonly agentsSession: AgentsSession;
  readonly recoveryCtl: ReturnType<typeof createConversationRecovery>;
  readonly presenter: ReturnType<typeof createChatViewPresenter>;
  readonly deliveries: Map<string, OpDelivery>;
  readonly loadOverlays: Map<string, string>;
  readonly seenOpenInFlight: Set<string>;
  readonly hadBackground: Set<string>;
  readonly childExpansion: ReturnType<typeof createExpansionState>;
  readonly idleGroupExpansion: ReturnType<typeof createIdleGroupExpansionState>;
  /** The displayed-child record (`childDelivery`, `childRestoreInFlight`). */
  readonly childState: ChildPresentationState;
  post(message: HostMessage): void;
  send(message: ServerFrame): void;
  readonly port: FactsPresentationPort;
};

export function createFactsSubscription(ctx: FactsSubscriptionCtx, state: FactsSubscriptionState) {
  const rollbackWatch = createRestoreRollbackWatch();
  function bindProjectFacts(projectId: string): void {
    ctx.conn.boundProjectId = projectId;
    ctx.agentsSession.clearStatuses();
    state.projectSubscription = ctx.deps.projectEvents.subscribe(projectId, event => {
      if (ctx.conn.lease !== "active") return;
      // An origin event is internal. It becomes a typed notice
      // on every other connection and never reaches a socket raw.
      if (event.t === "tab/origin") {
        ctx.port.onTabOrigin(event);
        return;
      }
      // A MessageCenter frame (3A): acting-tab-only and origin rules apply here,
      // so a targeted message never reaches another tab and the tab that caused
      // an event does not see the notice it already knows.
      if (event.t === "messages/frame") {
        if (event.targetTabId !== undefined && event.targetTabId !== ctx.tabId) return;
        if (event.originTabId !== undefined && event.originTabId === ctx.tabId) return;
        ctx.post(event.frame);
        return;
      }
      // The favorites echo is project-scoped and internal.
      // It becomes one patch for this tab's focused chat only when that chat runs
      // the same registry agent, and is never forwarded raw.
      if (event.t === "model-favorites/effective") {
        const focused = ctx.conn.focusedChatId === "" ? undefined : ctx.deps.projects.get(projectId)?.application()?.registry.get(ctx.conn.focusedChatId);
        if (ctx.conn.view === "show-chat" && focused?.agentName === event.agentName) {
          ctx.post({ t: "model-favorites", chatId: ctx.conn.focusedChatId, favorites: event.favorites });
        }
        return;
      }
      // A project-scoped Agents fact changed (metadata, capabilities or
      // consent) — this connection re-projects only its own snapshot.
      if (event.t === "agents/changed") {
        if (event.projectId === ctx.conn.boundProjectId) {
          // An expanded agent that became live (a grant elsewhere)
          // starts this tab's own operation; a no-longer-live agent's slot is
          // released.
          ctx.agentsSession.onFactsChanged();
          ctx.port.postAgents();
        }
        return;
      }
      // A busy-send setting change re-pushes the composer's Send now default
      // fact on the frames that carry it, without a reload.
      if (event.t === "settings/effective") {
        if (ctx.conn.receivesProjectBroadcasts && event.changed.includes("busySendMode")
          && ctx.conn.view === "show-chat" && ctx.conn.focusedChatId !== "") {
          const chatId = ctx.conn.focusedChatId;
          const runtime = ctx.deps.projects.get(projectId);
          const chat = runtime?.application()?.registry.get(chatId)?.chat;
          if (chat !== undefined) {
            const stateWord = ctx.port.projections.headerOf(chatId)?.stateWord ?? null;
            ctx.presenter.replayTurn(chatId, chat.state(), stateWord, () => {}, m => ctx.post(m));
            ctx.port.postQueuedPrompts(chatId);
          }
        }
        if (!ctx.conn.receivesProjectBroadcasts) return;
        ctx.send(event);
        return;
      }
      // An agent definition change (e.g. hiddenOptions) re-pushes the focused
      // chat's options frame without reconnecting.
      if (event.t === "configuration/effective") {
        if (ctx.conn.receivesProjectBroadcasts && ctx.conn.view === "show-chat" && ctx.conn.focusedChatId !== "") {
          const runtime = ctx.deps.projects.get(projectId);
          const application = runtime?.application();
          const entry = application?.registry.get(ctx.conn.focusedChatId);
          if (runtime !== undefined && entry !== undefined && event.changed.includes(entry.agentName)) {
            ctx.post(ctx.port.projections.sessionMetaOf(runtime, ctx.conn.focusedChatId, application));
          }
        }
        if (!ctx.conn.receivesProjectBroadcasts) return;
        ctx.send(event);
        return;
      }
      if (!ctx.conn.receivesProjectBroadcasts) return;
      ctx.send(event);
    });
    const runtime = ctx.deps.projects.get(projectId);
    if (runtime !== undefined) {
      state.runtimeHold?.();
      state.runtimeHold = runtime.hold();
      // One presentation per bound connection — per-connection unread
      // and stopping transients never leak between connections.
      ctx.conn.rootsPresentation = createRootsPresentation({
        runtime,
        // The tab context's read model survives a resume; a
        // bind without one (never in practice) keeps the default.
        readStates: ctx.conn.context?.readStates,
        sharedReadStates: runtime.sharedReadStates(),
        displayNameFor: agentName =>
          agentDisplayName(ctx.deps.catalogFor(projectId), agentName),
        selection: () => ctx.conn.view === "show-child" && ctx.conn.displayedChild !== undefined
          ? { t: "child", chatId: ctx.conn.displayedChild.chatId, childId: ctx.conn.displayedChild.childId }
          : ctx.conn.view === "show-chat" && ctx.conn.focusedChatId !== ""
            ? { t: "conversation", chatId: ctx.conn.focusedChatId }
            : { t: "none" },
        // This connection's projected child rows (expansion + selection).
        childRows: (chatId, unreadOf) => ctx.port.projections.childRowsOf(chatId, unreadOf),
        // Per-connection draft boolean and the one pending stop decision the
        // shared card renderer turns into an inline confirmation.
        hasDraft: chatId => ctx.port.draftOfChat(chatId).kind === "present",
        // Advertise an action only while its command is
        // live for this root — a dead control is never rendered.
        permittedActionsFor: root => {
          const actions: OverviewPermittedAction[] = ["rename", "stop-and-close", "new-with-agent"];
          const turn = root.turn.phase;
          if (turn === "running" || turn === "waiting" || turn === "cancelRequested") {
            actions.push("cancel-turn");
          }
          // restartOffered is the same eligibility the restart command revalidates.
          if (ctx.recoveryCtl.restartOffered(root.chatId)) actions.push("restart-request");
          // A pin is remembered for the session.
          if (root.sessionId !== undefined) actions.push("pin");
          actions.push("mark-unread");
          return actions;
        },
        confirmations: () => {
          const pending = pendingStopChatIdOf(ctx.conn.stopFlow);
          return pending !== undefined
            ? [cardConfirmationOf(
                pending,
                ctx.port.draftOfChat(pending).kind === "present",
                runtime.application()?.registry.get(pending)?.chat,
                runtime.stoppedChats.pendingStopQuestion(pending),
              )]
            : [];
        },
      });
      // One runtime title write re-projects every bound tab.
      state.titleSubscription = runtime.onTitleChange(() => ctx.port.publishRoots());
      // A tab that only displays shared facts still receives them.
      ctx.port.attachFacts(projectId);
      // A recorder/capability/options write re-projects the snapshot;
      // the post itself is content-deduped.
      state.agentsStoresUnsubscribe?.();
      state.agentsStoresUnsubscribe = runtime.stores().onChange(() => {
        if (ctx.conn.boundProjectId === projectId) {
          ctx.agentsSession.onFactsChanged();
          ctx.port.postAgents();
          ctx.port.scheduleRoots(); // a chat was pinned
        }
      });
    }
    ctx.port.postAgents();
    ctx.port.publishRoots();
    ctx.port.projections.postMessagesSnapshot();
  }

  type FactHandlers = {
    [T in ProjectFactEvent["type"]]: (event: Extract<ProjectFactEvent, { type: T }>, runtime: ProjectRuntime, application: ChatApplication) => void;
  };
  type AggregateFact = Extract<ProjectFactEvent, { type: "aggregate" }>;
  type AggregateFactHandlers = {
    [S in AggregateFact["seam"]]: (event: Extract<AggregateFact, { seam: S }>, runtime: ProjectRuntime, application: ChatApplication) => void;
  };

  /** One handler per fact event type; the `lease !== "active"` fence runs before any of them. */
  const factHandlers = {
    registered: (event, runtime, application) => {
      // Only the connection that launched this
      // root presents it. A welcome, launcher or consent surface, a focused
      // root and an empty selection all stay exactly as they are — a project
      // level registration never decides another connection's presentation.
      const launch = ctx.conn.context?.launch;
      // A launch registers exactly one root; a later same-agent registration
      // (a saved session opened by any tab) belongs to someone else.
      if (launch !== undefined && launch.chatId === undefined && launch.outcome === undefined && launch.agentName === event.agentName) {
        launch.chatId = event.chatId;
        ctx.conn.launchingChatId = event.chatId;
        // An inactive closure records only the launch outcome;
        // the resumed connection presents it (never this fenced view).
        if (ctx.conn.lease === "active") {
          ctx.port.presentLiveChat(runtime, application, event.chatId, launch.startId);
          // The one other-tab signal: a content-free, attributed "created".
          ctx.deps.projectEvents.publish(runtime.projectId, {
            t: "tab/origin",
            projectId: runtime.projectId,
            kind: "created",
            chatId: event.chatId,
            originTabId: ctx.tabId,
          });
        }
        return;
      }
      ctx.port.publishRoots();
      return;
    },
    // Every connected view retains its OWN draft before the
    // live entry disappears.
    stopping: (event, runtime) => {
      // A stopped chat's partial values are dead in
      // every connection, whether or not this one is focused on it.
      ctx.conn.viewContext.retainPartialForms(event.chatId, []);
      if (!ctx.conn.seenChats.has(event.chatId)) return;
      const text = ctx.conn.viewContext.displayStore.draftOf(event.chatId);
      const revision = ctx.conn.viewContext.displayStore.draftRevisionOf(event.chatId);
      const record = runtime.stoppedChats.retainStopped({
        // The stable context token, never the connection.
        tabId: ctx.conn.context!.token,
        chatId: event.chatId,
        draft: text === "" ? { kind: "absent", revision } : { kind: "present", text, revision },
      });
      if (record !== undefined) ctx.conn.retainedStop.set(event.chatId, record.recordId);
      // The connection that initiated this stop attributes
      // it to every other view while the shared title is still owned.
      if (isStoppingChat(ctx.conn.stopFlow, event.chatId)) {
        ctx.deps.projectEvents.publish(runtime.projectId, {
          t: "tab/origin",
          projectId: runtime.projectId,
          kind: "stopped",
          chatId: event.chatId,
          originTabId: ctx.tabId,
        });
      }
      // The card reports Stopping until the membership removal.
      ctx.conn.rootsPresentation?.markStopping(event.chatId);
      ctx.port.publishRoots();
      return;
    },
    membership: (event, runtime, application) => {
      // A registration or retirement is an open-in-chat fact — every
      // bound tab re-projects its rows without an agents command.
      ctx.port.postAgents();
      // Removal clears the chat's partial values here too.
      for (const chatId of ctx.conn.seenChats) {
        if (!event.chatIds.includes(chatId)) ctx.conn.viewContext.retainPartialForms(chatId, []);
      }
      // The notice ends with its root — drop the retired chat's
      // payload-free uncertain tombstones.
      for (const chatId of event.removed ?? []) {
        if (application.registry.get(chatId) === undefined) {
          application.service.acceptance().retireChat(chatId);
          // A root's expansion records end with the root.
          ctx.childExpansion.retire(chatId);
          ctx.idleGroupExpansion.retire(chatId);
        }
      }
      // The successor must read the order captured BEFORE
      // this removal; publishRoots() updates the presentation's lastOrder.
      const removalOrder = ctx.conn.rootsPresentation?.order() ?? [];
      // Another connection (or this one) retired the displayed chat. The
      // initiator owns the direct stop response; every other view gets the
      // truthful end notice, with its own retained work already stored.
      if ((ctx.conn.view === "show-chat" || ctx.conn.view === "show-child") && ctx.conn.focusedChatId !== "" && !event.chatIds.includes(ctx.conn.focusedChatId) && !isStoppingChat(ctx.conn.stopFlow, ctx.conn.focusedChatId)) {
        const endedChatId = ctx.conn.focusedChatId;
        ctx.port.disposeChildDelivery();
        // A chat that failed before establishment was never a conversation:
        // report the launch failure (startGranted does), never a stop.
        if (ctx.conn.launchingChatId === endedChatId) {
          ctx.port.show({ kind: "launcher" });
          ctx.port.publishRoots();
          return;
        }
        // The shared title is retired with the root, so the
        // context's last presented title names the ended surface.
        const endedLabel = ctx.conn.context?.surface.kind === "chat" && ctx.conn.context.surface.chatId === endedChatId
          ? ctx.conn.context.surface.title
          : undefined;
        const endedTitle = endedLabel ?? endedChatId;
        const clearedQueued = runtime.stoppedChats.stopClearedCount(endedChatId);
        const clearedNext = runtime.stoppedChats.stopClearedNextCount(endedChatId);
        // A chat that stopped with failed work keeps
        // this tab on the stopped surface so the rows stay reachable.
        const endedHasFailed = runtime.failedWorkRows(endedChatId).length > 0;
        ctx.send({
          t: "stop/ended",
          chatId: endedChatId,
          clearedQueued,
          ...(clearedNext > 0 ? { clearedNext } : {}),
          failedWork: endedHasFailed,
        });
        ctx.conn.viewContext.displayStore.setDraft(endedChatId, "");
        ctx.port.show({ kind: "stopped", chatId: endedChatId, title: endedTitle });
        // This tab's own unsent text is retained privately and recoverable by
        // this tab only — never the initiator's text.
        ctx.port.postStopped(endedChatId, clearedQueued, clearedNext);
        ctx.port.statusSinkFor(runtime.projectId)?.clear(deliveryStatusKey(ctx.tabId, endedChatId));
        if (endedHasFailed) ctx.port.postFailedWork(endedChatId);
        // Next → previous root, else the launcher. Unaffected
        // selections never reach this branch.
        const successor = endedHasFailed
          ? undefined
          : ctx.port.presentSuccessor(endedChatId, removalOrder, runtime, application);
        if (successor === undefined) ctx.port.projections.postWelcome();
        // The stop outcome and the successor sentence (4C), exactly where the
        // browser used to compose them from these same frames.
        const stopSink = ctx.port.statusSinkFor(runtime.projectId);
        if (stopSink !== undefined) {
          const stopKey = stopStatusKey(ctx.tabId);
          if (clearedQueued > 0 || clearedNext > 0 || endedHasFailed) {
            raiseStopStopped(stopSink, stopKey, clearedQueued, endedHasFailed, ctx.tabId, clearedNext);
          } else if (endedLabel !== undefined) {
            if (successor !== undefined) {
              raiseStopSuccessor(stopSink, stopKey, endedLabel, ctx.conn.rootsPresentation?.titleOf(successor) ?? "the chat", ctx.tabId);
            } else {
              raiseStopSuccessorLauncher(stopSink, stopKey, endedLabel, ctx.tabId);
            }
          }
        }
      }
      ctx.port.publishRoots();
      return;
    },
    overlay: () => {},
    aggregate: (event, runtime, application) => {
      (aggregateHandlers[event.seam] as (event: AggregateFact, runtime: ProjectRuntime, application: ChatApplication) => void)(event, runtime, application);
    },
  } satisfies FactHandlers;

  /** One handler per aggregate seam. Each re-projects the roots exactly where the old chain did, before its own body. */
  const aggregateHandlers = {
    emit: (event, _runtime, application) => {
      // focused or not — a hidden or covered tab keeps the root unread.
      if (ctx.conn.rootsPresentation !== undefined) {
        const envelope = event.args[0];
        const revision = envelope?.rev;
        const op = envelope?.op;
        if (op?.kind === "append" && typeof op.item?.id === "string" && typeof revision === "number") {
          const change = ctx.conn.rootsPresentation.noteAppend(event.chatId, revision, op.item.id);
          if (change.changed && ctx.conn.view === "show-chat" && ctx.conn.focusedChatId === event.chatId) {
            ctx.post({ t: "unseen", chatId: event.chatId, firstUnseen: change.firstUnseen ?? null });
          }
        }
      }
      ctx.port.scheduleRoots();
      const envelope = event.args[0];
      // The first agent row of a turn proves it is under way; the receipt
      // line yields to it (4C), as the browser's own clear did.
      if (ctx.conn.view === "show-chat" && ctx.conn.focusedChatId === event.chatId
        && provesTurnUnderWay(envelope.op, (application.registry.get(event.chatId)?.chat.state().turn.phase ?? "idle") !== "idle")) {
        ctx.port.clearDeliveryStatus(event.chatId);
      }
      ctx.deliveries.get(event.chatId)?.deliver({ t: "op", chatId: event.chatId, rev: envelope.rev, op: envelope.op });
      return;
    },
    onStateChange: (event, runtime, application) => {
      const rolledBack = rollbackWatch.rolledBack(event.chatId, event.args[0]);
      // The open-in-chat suffix follows the registry and a chat's own
      // session id, so every tab re-projects on a state change (deduped).
      ctx.port.postAgents();
      // A presented overlay settles from host facts — a reloaded tab
      // has no opening claim of its own, so its down frame comes from here.
      if (ctx.seenOpenInFlight.has(event.chatId)) {
        const binding = application.registry.get(event.chatId)?.chat.state().binding.state;
        if (binding !== "opening-existing" && !ctx.loadOverlays.has(event.chatId)) {
          ctx.seenOpenInFlight.delete(event.chatId);
          ctx.post({ t: "load/overlay", chatId: event.chatId, up: false, label: null });
        }
      }
      // Re-projects the roots snapshot; equal content is deduped before the wire.
      ctx.port.scheduleRoots();
      // A displayed child follows the owning root's
      // binding — staging, then one silent re-presentation at the terminal
      // state. The root recovery card and restart offer stay root-owned.
      if (ctx.conn.view === "show-child" && ctx.conn.displayedChild !== undefined && event.chatId === ctx.conn.displayedChild.chatId) {
        ctx.port.handleDisplayedChildBinding(
          runtime,
          application,
          event.chatId,
          ctx.conn.displayedChild.childId,
          event.args[0].binding?.state,
        );
        return;
      }
      // Only the selected root's turn state reaches this connection.
      if (ctx.conn.view !== "show-chat" || event.chatId !== ctx.conn.focusedChatId) return;
      // The agent's prompt capabilities arrive with the
      // connection, so attachment support may flip after presentation.
      ctx.port.refreshAttachSupport(event.chatId);
      // V9 (D6c): the Retry gate follows the live connection's version.
      ctx.port.refreshFailedRetry(event.chatId);
      const state = event.args[0];
      if (rolledBack) {
        ctx.conn.recoveryConfirmations = clearResync(ctx.conn.recoveryConfirmations);
        ctx.port.representIfPresented(event.chatId);
        return;
      }
      // The restoration window keeps the retained
      // transcript mounted. Its ops belong to the retiring generation, so
      // drop the delivery until the binding reaches a terminal state; no
      // snapshot is pushed in between (no empty flash).
      if (state.binding?.state === "restoration-required") {
        ctx.conn.recoveryConfirmations = armResync(ctx.conn.recoveryConfirmations, event.chatId);
        ctx.deliveries.delete(event.chatId);
        ctx.port.projections.postRecovery(event.chatId);
        ctx.port.projections.postRestart(event.chatId);
        return;
      }
      if (resyncChatIdOf(ctx.conn.recoveryConfirmations) === event.chatId) {
        // The shipped silent-resync primitive installs the one fresh base:
        // resume → same rows, load → the committed replacement, rollback →
        // the pre-restore rows. It announces nothing and replays no op.
        ctx.conn.recoveryConfirmations = clearResync(ctx.conn.recoveryConfirmations);
        ctx.port.representIfPresented(event.chatId);
        return;
      }
      // The banner follows the rail — one live state word from the
      // same root projection the overview card uses.
      const stateWord = ctx.port.projections.headerOf(event.chatId)?.stateWord ?? null;
      ctx.presenter.replayTurn(event.chatId, state, stateWord, () => {}, m => ctx.post(m));
      // Background work can change while the turn stays idle, so
      // it rides its own live frame rather than only the next header push.
      // A v1 chat never sees the frame.
      const background = ctx.port.projections.backgroundOf(event.chatId);
      if (ctx.hadBackground.has(event.chatId)) {
        ctx.post({ t: "background", chatId: event.chatId, text: background.backgroundText, items: background.backgroundItems });
      }
      // The recovery card and restart offer follow the binding/turn.
      ctx.port.projections.postRecovery(event.chatId);
      ctx.port.projections.postRestart(event.chatId);
      return;
    },
    onSubagentsChange: (event, runtime, application) => {
      // Re-projects the roots snapshot; equal content is deduped before the wire.
      ctx.port.scheduleRoots();
      // The displayed strip patches only on a displayed-value
      // change; the roots publish above already ran.
      ctx.port.postDisplayedChildFacts(runtime, application, event.chatId, event.args[0].childId);
      return;
    },
    onChildOp: (event, _runtime, application) => {
      // The displayed child's own op stream — never a root
      // frame, never the root revision handoff.
      const env = event.args[0];
      // Every child append is recorded for this connection,
      // displayed or not, exactly like the root read model.
      const op = env.op;
      if (op.kind === "append" && typeof op.item.id === "string") {
        ctx.conn.rootsPresentation?.noteChildAppend(env.rootChatId, env.childId, env.rev, op.item.id);
      }
      // A rolled-back generation's staged op is never
      // appended onto the displayed transcript; the terminal re-presentation
      // installs the committed or rolled-back snapshot instead.
      if (!ctx.childState.childRestoreInFlight
        && ctx.conn.displayedChild?.chatId === env.rootChatId
        && ctx.conn.displayedChild.childId === env.childId) {
        const entry = application.registry.get(env.rootChatId);
        const node = childNodeOf(entry?.chat, env.childId);
        const deliveredOp = entry !== undefined && node !== undefined
          ? decorateChildAppendOp(env.op, node, entry.cwd)
          : env.op;
        ctx.childState.childDelivery?.deliver({ t: "op", chatId: env.rootChatId, rev: env.rev, op: deliveredOp, childId: env.childId });
      }
      ctx.port.scheduleRoots();
      return;
    },
    onSessionInfo: (event, runtime, application) => {
      // Re-projects the roots snapshot; equal content is deduped before the wire.
      ctx.port.scheduleRoots();
      // One authoritative session-meta per
      // aggregate fact — the option cascade/rollback and live usage path.
      // Each connection's own subscription is what makes "every tab of that
      // chat" true; a broadcast would leak to tabs focused elsewhere.
      if (ctx.conn.view !== "show-chat" || event.chatId !== ctx.conn.focusedChatId) return;
      ctx.post(ctx.port.projections.sessionMetaOf(runtime, event.chatId, application));
      return;
    },
    onQueuedChange: (event, _runtime, application) => {
      // Re-projects the roots snapshot; equal content is deduped before the wire.
      ctx.port.scheduleRoots();
      // A live membership change reaches every
      // connection presenting the chat — the host's own projection, never
      // a renderer delta heuristic.
      if (ctx.conn.view !== "show-chat" || event.chatId !== ctx.conn.focusedChatId) return;
      const queue = event.args[0];
      const chat = application.registry.get(event.chatId)?.chat;
      ctx.post(projectQueuedPrompts(event.chatId, queue, sendNowFactsOf(chat), true));
      return;
    },
    onTurnHealth: (event) => {
      // Re-projects the roots snapshot; equal content is deduped before the wire.
      ctx.port.scheduleRoots();
      // A live watchdog change reaches only the
      // connection presenting the chat; presentation carries the same fact
      // through postMetaTail, so a foreign chat or a hidden view gets nothing.
      if (ctx.conn.view !== "show-chat" || event.chatId !== ctx.conn.focusedChatId) return;
      ctx.port.postTurnHealthNow(event.chatId);
      return;
    },
    onHealthDismissal: (event) => {
      // Re-projects the roots snapshot; equal content is deduped before the wire.
      ctx.port.scheduleRoots();
      // Every attached view of the chat sees the same dismissed
      // fact; the overview card was already republished through the roots
      // schedule.
      if (event.chatId === ctx.conn.focusedChatId) ctx.port.postTurnHealthNow(event.chatId);
      return;
    },
      // Pending/settled permission facts push to every connected view
      // of the project — the request is owned by the chat, never the tab.
    onInteractionsChange: (event) => {
      // Re-projects the roots snapshot; equal content is deduped before the wire.
      ctx.port.scheduleRoots();
      // Tab-local partial values survive only while their
      // form card is still pending. The prune runs
      // for EVERY connection, before the focus gate — a value never outlives
      // its request just because this tab looks at another root.
      // A settlement elsewhere is reported before the drop.
      ctx.port.noteVanishedForms(event.chatId);
      ctx.port.retainPartialForms(event.chatId);
      // The displayed child's card set follows every card
      // arrival and settlement; the root set never reaches a child view.
      if (ctx.conn.view === "show-child" && ctx.conn.displayedChild !== undefined && event.chatId === ctx.conn.displayedChild.chatId) {
        ctx.port.postInteractions(event.chatId, ctx.conn.displayedChild.childId);
        return;
      }
      // Non-selected roots never push their cards into this connection.
      if (ctx.conn.view !== "show-chat" || event.chatId !== ctx.conn.focusedChatId) return;
      // A pending request or URL card is visible work; the receipt line
      // yields to it, exactly as the browser's own clear did (4C).
      const posted = ctx.port.postInteractions(event.chatId);
      const pending = posted?.some(card =>
        (card.kind === "permission" || card.kind === "elicitation")
        && (typeof card.requestId === "string" || typeof card.requestId === "number"));
      if (pending === true) ctx.port.clearDeliveryStatus(event.chatId);
      return;
    },
    // Not dispatched: ProjectFacts records them, no view acts on them yet.
    onQueuedDeliveryFailure: () => {},
    onOptionError: () => {},
  } satisfies AggregateFactHandlers;

  function ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void {
    // One connection owns one project's facts stream. A
    // late activation of another project never subscribes it onto this socket.
    if (ctx.conn.boundProjectId !== undefined && ctx.conn.boundProjectId !== runtime.projectId) return;
    if (state.factsSubscriptions.has(runtime.projectId)) return;
    const unsubscribe = application.facts.subscribe(event => {
      // A superseded closure is just as fenced as a disconnected
      // one — its re-subscribed handler must never mutate the shared context.
      if (ctx.conn.lease !== "active") return;
      (factHandlers[event.type] as (event: ProjectFactEvent, runtime: ProjectRuntime, application: ChatApplication) => void)(event, runtime, application);
    });
    state.factsSubscriptions.set(runtime.projectId, unsubscribe);
    // One subscription per runtime for chat-owned failed work and for
    // settled queued receipts. Both are released with the connection.
    if (!state.failedWorkSubscriptions.has(runtime.projectId)) {
      const offFailedWork = runtime.onFailedWorkChange(change => {
        if (ctx.conn.lease !== "active") return;
        // A stopped surface for this chat stays subscribed —
        // a settle racing the stop still reaches it.
        const presented = ctx.conn.view === "show-chat" && ctx.conn.focusedChatId === change.chatId;
        const stoppedSurface = ctx.conn.context?.surface.kind === "stopped" && ctx.conn.context.surface.chatId === change.chatId;
        if (!presented && !stoppedSurface) return;
        ctx.port.postFailedWork(change.chatId, {
          live: true,
          ...(change.kind === "added" && change.via === "direct"
            ? { inserted: { itemId: change.itemId, outcome: change.outcome, via: change.via } }
            : {}),
        });
      });
      state.failedWorkSubscriptions.set(runtime.projectId, offFailedWork);
    }
    if (!state.receiptSubscriptions.has(runtime.projectId)) {
      const offReceipt = runtime.onQueuedReceipt(record => {
        if (ctx.conn.context === undefined || ctx.conn.context.token !== record.identity.tabId) return;
        const receipt: ReceiptView = record.outcome === "failed" || record.outcome === "uncertain"
          ? { ...ctx.port.receiptOf(record), failedWork: true as const }
          : ctx.port.receiptOf(record);
        if (ctx.conn.lease !== "active") {
          ctx.port.deliverSettledReceipt(ctx.conn.context, receipt);
          return;
        }
        ctx.post({ t: "receipt", ...receipt });
      });
      state.receiptSubscriptions.set(runtime.projectId, offReceipt);
    }
  }

  return { bindProjectFacts, ensureFactsSubscribed };
}
