// The typed view channel. One WebSocket per admitted browser context
// (ViewContext + presenter). Commands are strictly validated against live
// server facts — runtime/project membership, connection lease, host view
// state and the shared intent validator — before any dispatch; unsupported
// commands are refused by default. Transport close releases the lease only:
// live chats, processes and pending state belong to the ProjectRuntime.

import { backgroundRunningText } from "../presentation/backgroundText.js";
import { describeUiCommand, logRefusedCommand } from "../wire/intentTrace.js";
import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { authorize } from "./authorize.js";
import type { createRuntimeAuthorization } from "./auth.js";
import type { ActivationPorts, ProjectRuntime } from "./projectTypes.js";
import type { StopCapture } from "../application/stopGuard.js";
import { runtimeTagOf } from "../application/byteOwnership.js";
import { createChatViewPresenter } from "../presentation/chatViewPresenter.js";
import type { HostMessage } from "../wire/protocol.js";
import type { ViewChannelDeps } from "./channelDeps.js";
import { validateCommandAuthority } from "./commandAuthority.js";
import { APP_RESET_ALL_COMMAND, validateAppResetIntent } from "../wire/intentValidator.js";
import type { ResetOutcome } from "../application/resetAll.js";
import type { AuthorityVerdict } from "./authority/types.js";
import { createAuthorityFacts } from "./authority/authorityFacts.js";
import { childCancelEffect } from "../application/chatCommands.js";
import { buildAuthCard } from "./authCard.js";
import type { StandaloneAuthDescription } from "./standaloneAuth.js";
import { randomBytes } from "node:crypto";
import { createAgentsSession, type AgentsSession } from "./agentsSession.js";
import { createConnectionState, type OpDelivery } from "./connectionState.js";
import type { ChatApplication } from "../application/chatApplication.js";
import { createChildPresentation, createChildPresentationState, formKeyOf } from "./childPresentation.js";
import { createChatSurfacePresentation } from "./chatSurfacePresentation.js";
import { createConfigurationBroadcast } from "./configurationBroadcast.js";
import { createConsentSurface } from "./consentSurface.js";
import { createChatPosters } from "./chatPosters.js";
import { createTabBinding, createTabBindingState } from "./tabBinding.js";
import { createStopResume } from "./stopResume.js";
import { createFactsSubscription, createFactsSubscriptionState, teardownFactsSubscriptions } from "./factsSubscription.js";
import { releaseConnectionState } from "./connectionRelease.js";
import type { RootsPresentation } from "./rootsPresentation.js";
import { successorOf } from "../agentOverview/rootsProjection.js";
import { createExpansionState, createIdleGroupExpansionState } from "../agentOverview/expansion.js";
import { createCloneTickets, type CloneTickets } from "./cloneTickets.js";
import type { TabContext, TabOwner } from "./tabContext.js";
import { isStopIdle } from "./stopFlowState.js";
import { createCoalescedPublisher } from "./coalescedPublisher.js";
import type { AgentRemovalPlan } from "./confirmationState.js";
import { createConversationRecovery, observeRecoverableChat } from "../host/conversationRecovery.js";
import { recoveryKindOf } from "../host/recoveryProjection.js";
import { ReconnectRefusedError } from "../application/chatService.js";
import { createCapturedBodyStore, type CapturedBodyStore } from "../host/capturedBodyStore.js";
import { createUploadIngress, type UploadIngress } from "./uploadIngress.js";
import { createDiagnosticsHandlers } from "./handlers/diagnostics.js";
import { createSettingsHandlers } from "./handlers/settings.js";
import { createFilesCapturedHandlers } from "./handlers/filesCaptured.js";
import { createLaunchConsentHandlers } from "./handlers/launchConsent.js";
import { createConfigurationHandlers, sortedAffected } from "./handlers/configuration.js";
import { createChatStopHandlers } from "./handlers/chatStop.js";
import { createChatInteractionsHandlers } from "./handlers/chatInteractions.js";
import { createChatTurnRecoveryHandlers } from "./handlers/chatTurnRecovery.js";
import { createChatComposerHandlers } from "./handlers/chatComposer.js";
import { createReceiptsHandlers } from "./handlers/receipts.js";
import { createFailedStopHandlers } from "./handlers/failedStop.js";
import { createAgentsDiscoveryHandlers } from "./handlers/agentsDiscovery.js";
import { createSubagentControlHandlers } from "./handlers/subagentControl.js";
import { createOverviewRootsHandlers } from "./handlers/overviewRoots.js";
import { createTabHandlers, type ClonePayload } from "./handlers/tab.js";
import { createMessagesHandlers } from "./handlers/messages.js";
import { createDispatchBoundary } from "./dispatchBoundary.js";
import { createRefusalAnswers } from "./refusalAnswers.js";
import { createConnectionAccess } from "./connectionAccess.js";
import { createConnectionProjections } from "./connectionProjections.js";
import { noticeFrame } from "../messages/noticeFrames.js";
import { chatOfMessage } from "../messages/messageActions.js";
import { createCardObserver } from "../messages/cardMessages.js";
import {
  deliveryStatusKey,
  raiseTabStatus,
  tabStatusKey,
} from "../messages/deliveryMessages.js";
import { AGENTS_BROWSE_FEATURE } from "../agentsView/contract.js";
import { createAgentsBrowseHandlers } from "./handlers/agentsBrowse.js";
import { PROJECT_FEED_FEATURE } from "../agentOverview/projectFeed.js";
import { createProjectFeedSource, type ProjectFeedSource } from "./projectFeed.js";
import { createProjectFeedHandlers } from "./handlers/projectFeed.js";
import { dispatchAuthorized, type HandlerFamilyModules } from "./handlers/index.js";
import { errorMessage } from "../util/errorMessage.js";
import { isPlainObject } from "../util/guards.js";

/** 53: host-side resolution of one stored transcript
 * location. The client never carries a path; the agent-reported path is
 * resolved against the receipt-time cwd, then contained by family identity and
 * a portable `path.relative`. Zero filesystem calls — the ordinary `files/read`
 * the client issues next performs the descriptor-verified read. */
// The cancel-activation mapping moved to the host-neutral chat command layer (both hosts use it).


// The plan type stays exported from this module for callers.

/**
 * Ordering edge: the renewal comparison is over sorted captures, so a
 * reordered-but-equal set is unchanged; a changed scope, entry revision,
 * revealed layer or chat id is renewed.
 */
export function sameAgentRemovalPlan(a: AgentRemovalPlan, b: AgentRemovalPlan): boolean {
  return a.name === b.name
    && a.scope === b.scope
    && a.projectId === b.projectId
    && a.entryRevision === b.entryRevision
    && a.reveals === b.reveals
    && JSON.stringify(sortedAffected(a.affected)) === JSON.stringify(sortedAffected(b.affected));
}

export function createViewChannel(server: Server, auth: ReturnType<typeof createRuntimeAuthorization>, deps: ViewChannelDeps) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 * 1024 });
  // One store per server — tickets are never module-global,
  // so two channels (or two servers in tests) never share authority.
  const cloneTickets = createCloneTickets<ClonePayload>({ ttlMs: deps.cloneTicketTtlMs ?? 60_000 });
  // One captured-body store per server, shared by all tabs.
  // The injected store exists only for tests that count mints.
  const capturedStore = deps.capturedBodyStore ?? createCapturedBodyStore();
  // One per server: every subscribed connection gets the same snapshot.
  const projectFeed = createProjectFeedSource({
    projects: deps.projects,
    displayNameFor: (projectId, agentName) => deps.catalogFor(projectId).find(entry => entry.name === agentName)?.agentDefinition.displayName,
    log: deps.log,
  });
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/api/stream") { socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"); return; }
    const address = server.address();
    if (!address || typeof address === "string") { socket.destroy(); return; }
    const status = !req.headers.origin ? 403 : authorize(req, address.port, "session", auth, deps.networkExposed ?? false, deps.allowedHosts);
    if (status !== 200) { socket.end(`HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}\r\nConnection: close\r\n\r\n`); return; }
    sockets.handleUpgrade(req, socket, head, ws => {
      ws.on("error", () => {});
      deps.log.debug(`channel: browser tab connected (open=${sockets.clients.size})`);
      ws.on("close", (code) => deps.log.debug(`channel: browser tab disconnected (code=${code}, open=${sockets.clients.size})`));
      attachView(ws, deps, cloneTickets, capturedStore, projectFeed);
    });
  });
  /** Reset-all step 5: tell every tab, then wait up to ~2 s for the sockets to drain. */
  async function broadcastReset(origin: unknown, outcome: ResetOutcome): Promise<void> {
    for (const ws of sockets.clients) {
      if (ws.readyState !== ws.OPEN) continue;
      const frame: HostMessage = {
        t: "app/reset-done",
        ok: outcome.ok,
        failures: outcome.failures.map((failure) => ({ path: failure.item, reason: failure.reason })),
        initiator: ws === origin,
        runtime: runtimeTagOf(deps.runtimeId),
      };
      ws.send(JSON.stringify(frame));
    }
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && [...sockets.clients].some((ws) => ws.readyState === ws.OPEN && ws.bufferedAmount > 0)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  return {
    broadcastReset,
    revoke() { for (const ws of sockets.clients) ws.close(1008, "Unauthorized"); },
    dispose() { for (const ws of sockets.clients) ws.terminate(); cloneTickets.dispose(); projectFeed.dispose(); sockets.close(); },
  };
}

function attachView(
  ws: WebSocket,
  deps: ViewChannelDeps,
  cloneTickets: CloneTickets<ClonePayload>,
  capturedStore: CapturedBodyStore,
  projectFeed: ProjectFeedSource,
): void {
  const log = deps.log;
  /** The facts this connection shares with its handler modules (N-2). */
  const conn = createConnectionState();
  const transmit = (message: unknown): void => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };
  /** The lease gates every frame — except the one superseded
   * frame, which is transmitted directly. A displaced closure therefore emits
   * nothing, including the raw paths that skip `post()`. */
  const send = (message: unknown): void => { if (speaks(message)) transmit(message); };
  /** A connection that browses agents hears of nothing else. */
  const speaks = (message: unknown): boolean => conn.lease === "active"
    && (!conn.browsing || String((message as { t?: unknown }).t).startsWith("agents"));
  /** This connection's tab identity. Minted before the first frame so
   * every advertised fact can name it; never a credential. */
  const tabId = randomBytes(8).toString("hex");
  transmit({ type: "session/status", status: "authorized", runtimeId: deps.runtimeId, tabId, features: [PROJECT_FEED_FEATURE, AGENTS_BROWSE_FEATURE] });

  const connectionAccess = createConnectionAccess({ conn, deps, tabId, log });
  const {
    authorizedRuntime, displayedChildIdFor, messageSinkOf, viewportExtras, setSurface, runSafely,
    statusSinkFor, actingSinkFor, clearDeliveryStatus, clearPresentedFieldFailures, pendingRuntime, entryOf,
    centerOf,
  } = connectionAccess;

  const presenter = createChatViewPresenter();
  const recoveryCtl = createConversationRecovery({
    chatIds: () => deps.projects.all().flatMap(runtime => runtime.application()?.registry.all().map(entry => entry.chatId) ?? []),
    observe: chatId => observeRecoverableChat(entryOf(chatId)),
    displayTitle: chatId => {
      const entry = entryOf(chatId);
      return conn.rootsPresentation?.titleOf(chatId) ?? entry?.agentName ?? chatId;
    },
    restart: async chatId => {
      const application = pendingRuntime()?.application();
      if (application === undefined || application.registry.get(chatId) === undefined) {
        throw new ReconnectRefusedError("unknown-chat", `Reconnect refused: chat ${chatId} is no longer live.`);
      }
      try {
        await application.service.reconnect(chatId);
      } catch (error) {
        // The restart port is where a refusal becomes visible; confirmRestart
        // maps the rethrow to "stale" and consumes the lease.
        conn.restartRefusalPosted = true;
        post(noticeFrame("recovery.restart-failed", { reason: errorMessage(error) }, { chatId, tone: "error" }));
        throw error;
      }
    },
    log,
  });
  /** This connection's identity inside a tab context. */
  const owner: TabOwner = {
    tabId,
    /** A settlement that lands after this connection was replaced
     * delivers its receipt to whichever connection now owns the context. */
    deliverReceipt: receipt => post({ t: "receipt", ...receipt }),
    /** One typed frame, then the fence — in one synchronous
     * step, so no command can be dispatched between them. The socket is never
     * closed here; the displaced tab keeps its last rendered facts. */
    notifySuperseded: () => {
      if (conn.lease === "superseded") return;
      // Raised before the fence, while this connection still receives its
      // project's frames; the sentence is per tab (4C).
      const sink = statusSinkFor(conn.context?.projectId);
      if (sink !== undefined) raiseTabStatus(sink, tabStatusKey(tabId), "tab.superseded", tabId);
      transmit({ t: "tab/superseded" });
      conn.lease = "superseded";
      // A queued coalesced publish must die with the displaced closure.
      rootsPublisher.dispose();
      agentsPublisher.dispose();
      projectFeedHandlers.dispose();
      recoveryCtl.dispose();
      // Release every seam that could still publish or mutate this closure's
      // facts; the shared tab context and its chats stay untouched.
      for (const delivery of deliveries.values()) delivery.cancel();
      deliveries.clear();
      disposeChildDelivery();
      disposeChildState();
      runSafely("agents dispose", releaseConnectionState({ agentsSession, loadOverlays, seenOpenInFlight }));
      teardownFactsSubscriptions(factsState, authSubscriptions, releaseBytesSubscription);
    },
  };
  /** 47: this connection's in-flight launch. A registration it caused
   * presents; any other registration is a background snapshot. */
  /** Live op delivery per chat — ops hold until the snapshot is installed. */
  const deliveries = new Map<string, OpDelivery>();
  /** The displayed child's bookkeeping and the project-facts subscription handles (P-5). */
  const childState = createChildPresentationState();
  const factsState = createFactsSubscriptionState();
  /** This connection's byte-store transitions for its context. */
  const tabBindingState = createTabBindingState();
  /** One auth-flow subscription per bound project (never per tab). */
  const authSubscriptions = new Map<string, () => void>();
  // The armed Restart lease's headline and a subagent's recovery banner are messages for
  // this tab, derived from the frames posted to it (4D). The sink follows the bound project.
  const cardProjects = new Map<string, string>();
  const cardMessages = createCardObserver({
    tabId,
    sink: {
      // A key is withdrawn from the project it was raised in, even after an unbind or rebind.
      raise: (code, scope, params, opts) => {
        if (opts?.key !== undefined && conn.boundProjectId !== undefined) cardProjects.set(opts.key, conn.boundProjectId);
        return statusSinkFor(conn.boundProjectId)?.raise(code, scope, params, opts);
      },
      clear: key => {
        const projectId = cardProjects.get(key) ?? conn.boundProjectId;
        cardProjects.delete(key);
        return statusSinkFor(projectId)?.clear(key) ?? false;
      },
    },
    recoveryKindOf: chatId => recoveryKindOf(entryOf(chatId)?.chat.state().binding),
  });
  const post = (message: HostMessage): void => {
    if (!speaks(message)) return;
    cardMessages.observe(message);
    send(message);
  };
  const projectFeedHandlers = createProjectFeedHandlers({ source: projectFeed, post });
  // One ingress owns decode, acceptance, notices and the chip
  // projection for every browser byte command on this connection.
  const ingress: UploadIngress = createUploadIngress({
    bytes: () => {
      const store = pendingRuntime()?.bytes();
      if (store === undefined) throw new Error("no bound byte store");
      return store;
    },
    hasChat: chatId => entryOf(chatId) !== undefined,
    capabilities: chatId => entryOf(chatId)?.chat.promptCapabilities() ?? null,
    post: message => post(message as HostMessage),
    log,
    refusals: () => actingSinkFor(pendingRuntime()?.projectId),
    tabId,
    ...(deps.uploadYield !== undefined ? { uploadYield: deps.uploadYield } : {}),
  });







  /** Drop this connection's child-expansion records with the closure —
   * they are per-connection state and own nothing outside it. */
  function disposeChildState(): void {
    const application = conn.boundProjectId === undefined ? undefined : deps.projects.get(conn.boundProjectId)?.application();
    for (const entry of application?.registry.all() ?? []) {
      childExpansion.retire(entry.chatId);
      idleGroupExpansion.retire(entry.chatId);
    }
    conn.displayedChild = undefined;
  }




  /** Re-install a fresh snapshot base for the presented chat after a
   * reconnect/restart settles (the shipped silent-resync primitive). */
  function representIfPresented(chatId: string): void {
    if (conn.lease !== "active" || conn.view !== "show-chat" || conn.focusedChatId !== chatId) return;
    const runtime = pendingRuntime();
    const application = runtime?.application();
    if (runtime !== undefined && application !== undefined && application.registry.get(chatId) !== undefined) {
      presentResumedChat(runtime, application, chatId);
    }
  }



  /** Present the next/previous root after a removal, or
   * report that no successor survives. Never moves when the caller already
   * focused something else — callers gate on focusedChatId. */
  function presentSuccessor(
    endedChatId: string,
    order: readonly string[],
    runtime: ProjectRuntime,
    application: ChatApplication,
  ): string | undefined {
    const next = successorOf(order, endedChatId);
    if (next === undefined || application.registry.get(next) === undefined) return undefined;
    presentLiveChat(runtime, application, next);
    return next;
  }

  /** This connection's in-flight explicit opens — the only chats whose
   * overlay it may cancel. The open itself belongs to the runtime,
   * so closing this socket drops the map without cancelling anything. */
  const loadOverlays = new Map<string, string>();
  /** Chats whose overlay this connection last presented as up, so a
   * host-side settle (including one after a reload) lifts it exactly once. */
  const seenOpenInFlight = new Set<string>();
  /** Chats that ever reported background work. Only these get the
   *  live frame (so a removal always arrives); v1 never does. */
  const hadBackground = new Set<string>();
  /** This connection's overview child state — one per-connection
   * expansion pair, exactly like the native coordinator's instances. */
  const childExpansion = createExpansionState();
  const idleGroupExpansion = createIdleGroupExpansionState();

  const projections = createConnectionProjections({
    conn, deps, tabId, loadOverlays, childExpansion, idleGroupExpansion, hadBackground, recoveryCtl,
    consentPending: () => consentPending(),
    pendingRuntime, entryOf, post, send,
  });
  const {
    favoritesFor, cachedOptionsFor, hiddenOptionsOf, cachedCommandsFor, postWelcome, childRowsOf,
    childIdsByChatOf, postRestart, postRecovery, hostState, openInFlight, openLabelOf,
    headerOf, postMessagesSnapshot,
  } = projections;

  /** One host-owned Agents session per tab — expansion, discovery
   * slots, one-shot statuses and the snapshot projection. */
  const agentsSession: AgentsSession = createAgentsSession({
    projectId: () => conn.boundProjectId,
    runtime: () => {
      const projectId = conn.boundProjectId;
      return projectId === undefined ? undefined : deps.projects.get(projectId);
    },
    catalogFor: projectId => deps.catalogFor(projectId),
    projectEvents: deps.projectEvents,
    now: () => Date.now(),
    requestSnapshot: force => postAgents(force === true),
  });
  const authorityFacts = createAuthorityFacts({ conn, tabId, deps, recoveryCtl, agentsSession, childIdsByChatOf });


  /** This connection's load-overlay claim: the host-state map plus the frame
   * the web app renders. */
  function setLoadOverlayState(chatId: string, up: boolean, label?: string): void {
    if (up) loadOverlays.set(chatId, label ?? openLabelOf(chatId));
    else loadOverlays.delete(chatId);
    post({ t: "load/overlay", chatId, up, label: up ? loadOverlays.get(chatId) ?? null : null });
  }


  /** High-frequency aggregate seams coalesce to at
   * most one roots publish per tick. The presentation's `snapshot()` returns
   * undefined for an equal projection, so it owns the content dedupe. */
  const rootsPublisher = createCoalescedPublisher<NonNullable<ReturnType<RootsPresentation["snapshot"]>>>({
    schedule: queueMicrotask,
    build: () => conn.lease !== "active" || conn.browsing || conn.rootsPresentation === undefined ? undefined : conn.rootsPresentation.snapshot(),
    send: (next, revision) => post({ t: "overview", snapshot: { ...next, overviewRev: revision } }),
  });

  function scheduleRoots(): void {
    rootsPublisher.schedule();
  }

  /** An immediate publish also flushes pending scheduled work. */
  function publishRoots(): void {
    rootsPublisher.publish();
  }


  /** A bound connection that is not presenting still shows the shared
   * roots (the Running rail). The runtime is activated by whichever tab
   * launches first, with no notification here, so attach lazily at each signal. */
  function attachFacts(projectId: string): void {
    const runtime = deps.projects.get(projectId);
    const application = runtime?.application();
    if (runtime !== undefined && application !== undefined) ensureFactsSubscribed(runtime, application);
  }

  /** The browser-built Agents snapshot. `rev` is stamped by the
   * publisher, never by the projection. Identical successive projections are
   * deduped; the first post of a connection always goes out and a refusal
   * answer forces its one frame. */
  const agentsPublisher = createCoalescedPublisher<ReturnType<AgentsSession["snapshot"]>>({
    build: () => {
      if (conn.lease !== "active") return undefined;
      const snapshot = agentsSession.snapshot();
      // The validator's membership truth is the snapshot the client last saw.
      agentsSession.recordPosted(snapshot.rows);
      return snapshot;
    },
    serialize: snapshot => JSON.stringify(snapshot),
    send: (snapshot, revision) => post({ t: "agents", snapshot: { ...snapshot, rev: revision } }),
  });

  function postAgents(force = false): void {
    agentsPublisher.publish({ force });
  }


  /** Bind the connection's one project and subscribe it to that project's
   * accepted-mutation broadcasts. Another project is never subscribed. */
  function bindProject(projectId: string): { resumed: boolean } | undefined {
    if (conn.boundProjectId !== undefined) return undefined;
    const resolution = resolveTabContext(projectId);
    bindProjectFacts(projectId);
    return resolution;
  }


  /** True while this connection presents nothing and holds no launch/consent. */
  function holdsNoProjectState(): boolean {
    return conn.view === "welcome"
      && conn.focusedChatId === ""
      && consentPending() === undefined
      && conn.context?.launch === undefined
      && conn.launchingChatId === undefined
      && isStopIdle(conn.stopFlow)
      // Retained work is recoverable through this project's runtime only.
      && conn.retainedStop.size === 0;
  }

  // The connection-level catalog (global) is a truthful
  // snapshot before any project is bound — the browser region renders at once.
  postAgents();



  const posters = createChatPosters({
    conn, deps, ingress, tabId, post, pendingRuntime, entryOf, statusSinkFor, owner,
  });
  const {
    postTurnHealthNow, postQueuedPrompts, postAttachments, descriptorOf, refreshAttachSupport,
    submissionIdentity, receiptOf, refreshFailedRetry, postFailedWork, postReceipts, deliverSettledReceipt,
  } = posters;

  /** The displayed child's presentation (P-5). It keeps its bookkeeping in `childState`
   * and reaches the facts subscription only through the lazy `ensureFactsSubscribed`. */
  const childPresentation = createChildPresentation({
    conn,
    deliveries,
    presenter,
    post,
    log,
    clearPresentedFieldFailures,
    setSurface,
    publishRoots,
    ensureFactsSubscribed: (runtime, application) => factsSubscription.ensureFactsSubscribed(runtime, application),
    ensureAuthSubscribed,
    bindProject,
    viewportExtras,
    pendingRuntime,
    send,
    authorityFacts,
    projects: deps.projects,
  }, childState);
  const {
    presentChild, disposeChildDelivery, postInteractions, retainPartialForms, noteVanishedForms,
    postChildStaleNotice, maybeChildTargetRefusedNotice, maybeChildAnswerStaleNotice,
  } = childPresentation;

  const refusalAnswers = createRefusalAnswers({
    conn,
    deps,
    tabId,
    send,
    post,
    agentsSession,
    postAgents,
    log,
    displayedChildIdFor,
    messageSinkOf,
    statusSinkFor,
    maybeChildTargetRefusedNotice,
    maybeChildAnswerStaleNotice,
  });
  const {
    answerRefusal, capturedRefusal, capturedRetry, capturedCopyOutcome, projectPathField, refuseSend,
  } = refusalAnswers;

  /** The chat-surface presentation (Q-10): present a live or resumed chat and the meta
   * tail. It reaches the facts subscription only through the lazy `ensureFactsSubscribed`. */
  const { presentLiveChat, presentResumedChat } = createChatSurfacePresentation({
    conn,
    deliveries,
    presenter,
    seenOpenInFlight,
    post,
    log,
    clearPresentedFieldFailures,
    bindProject,
    postMessagesSnapshot,
    disposeChildDelivery,
    ensureFactsSubscribed: (runtime, application) => factsSubscription.ensureFactsSubscribed(runtime, application),
    ensureAuthSubscribed,
    setSurface,
    draftOfChat,
    viewportExtras,
    headerOf,
    cachedOptionsFor,
    cachedCommandsFor,
    hiddenOptionsOf,
    favoritesFor,
    openInFlight,
    openLabelOf,
    postInteractions,
    postAuthCard,
    publishRoots,
    pendingRuntime,
    postFailedWork,
    postRecovery,
    postRestart,
    postAttachments,
    postTurnHealthNow,
  });

  /** The tab-context binding (Q-10): origin events, first-bind context resolution and
   * unbind. It reaches the facts subscription only through `attachFacts`. */
  const { onTabOrigin, resolveTabContext, unbindProject, releaseBytesSubscription } = createTabBinding({
    conn,
    deps,
    tabId,
    owner,
    factsState,
    childState,
    agentsSession,
    loadOverlays,
    seenOpenInFlight,
    authSubscriptions,
    post,
    send,
    log,
    statusSinkFor,
    postAttachments,
    attachFacts,
    publishRoots,
    formKeyOf,
  }, tabBindingState);

  const consentSurface = createConsentSurface({
    conn,
    deps,
    send,
    post,
    setSurface,
    postWelcome,
    presentLiveChat,
    runSafely,
    activationPorts,
    ensureFactsSubscribed: (runtime, application) => factsSubscription.ensureFactsSubscribed(runtime, application),
    ensureAuthSubscribed,
  });
  const { consentPending, consentMessage, sameLaunchTuple } = consentSurface;

  /** Stop and resume (Q-10): the stop outcome, the resumed-surface rehydration and the
   * granted launch. It reads only the shared connection facts and the callbacks below. */
  const { resumeSurface, restoreChild, startGranted: resumeStartGranted, applyStopOutcome } = createStopResume({
    conn,
    deps,
    tabId,
    send,
    log,
    setSurface,
    postWelcome,
    postStopped,
    postFailedWork,
    publishRoots,
    pendingRuntime,
    statusSinkFor,
    actingSinkFor,
    consentPending,
    sameLaunchTuple,
    consentMessage,
    presentLiveChat,
    presentResumedChat,
    presentChild,
    presentSuccessor,
    activationPorts,
    ensureFactsSubscribed: (runtime, application) => factsSubscription.ensureFactsSubscribed(runtime, application),
    ensureAuthSubscribed,
    recordLaunchOutcome,
    stopConsequences,
  });
  consentSurface.attachStartGranted(resumeStartGranted);

  /** The project-facts subscription (P-5): per-bind subscriptions, the fact and
   * aggregate handler maps and `ensureFactsSubscribed`. */
  const factsSubscription = createFactsSubscription({
    conn,
    deps,
    tabId,
    agentsSession,
    recoveryCtl,
    presenter,
    deliveries,
    loadOverlays,
    seenOpenInFlight,
    hadBackground,
    childExpansion,
    idleGroupExpansion,
    childState,
    post,
    send,
    port: {
      scheduleRoots,
      publishRoots,
      postAgents,
      statusSinkFor,
      setSurface,
      receiptOf,
      postTurnHealthNow,
      postQueuedPrompts,
      projections,
      postInteractions,
      postFailedWork,
      draftOfChat,
      clearDeliveryStatus,
      retainPartialForms,
      representIfPresented,
      refreshFailedRetry,
      refreshAttachSupport,
      presentSuccessor,
      presentLiveChat,
      postStopped,
      onTabOrigin,
      noteVanishedForms,
      deliverSettledReceipt,
      attachFacts,
      postDisplayedChildFacts: childPresentation.postDisplayedChildFacts,
      handleDisplayedChildBinding: childPresentation.handleDisplayedChildBinding,
      disposeChildDelivery,
    },
  }, factsState);
  const { bindProjectFacts, ensureFactsSubscribed } = factsSubscription;

  /**
   * One auth-flow subscription per bound project.
   * A flow change for a chat is projected only to connections whose focused
   * chat IS that chat — never broadcast to another chat or project.
   */
  function ensureAuthSubscribed(runtime: ProjectRuntime): void {
    if (conn.boundProjectId !== undefined && conn.boundProjectId !== runtime.projectId) return;
    if (authSubscriptions.has(runtime.projectId)) return;
    const auth = runtime.auth();
    if (auth === undefined) return;
    const unsubscribe = auth.subscribe((chatId, description) => {
      if (conn.lease !== "active") return;
      if (conn.view !== "show-chat" || conn.focusedChatId !== chatId) return;
      postAuthCard(chatId, description);
    });
    authSubscriptions.set(runtime.projectId, unsubscribe);
  }

  /**
   * A full replacement of the host-composed card for one chat. Manual
   * guidance and retention are recomputed from the live runtime handle on
   * every push; a retired flow projects the explicit `none` state so a live
   * chat never keeps a stale sign-in card.
   */
  function postAuthCard(chatId: string, description: StandaloneAuthDescription | undefined): void {
    if (conn.lease !== "active") return;
    const runtime = pendingRuntime();
    const entry = runtime?.application()?.registry.get(chatId);
    if (runtime === undefined || entry === undefined) return;
    post(buildAuthCard(chatId, description, { agentDefinition: () => entry.chat.agentDefinition(), cwd: entry.cwd }));
  }


  function activationPorts(runtime: ProjectRuntime): ActivationPorts {
    return {
      catalog: () => deps.catalogFor(runtime.projectId),
      createHostDeps: (agentName, chatId) => deps.ports.createHostDeps(agentName, runtime.projectId, chatId),
      log,
    };
  }



  /** A launch outcome is consumed once. While this
   * closure still owns the context and is active, the promise presents in
   * place and the attempt is cleared; a disconnected closure records the
   * outcome for the resumed connection instead. */
  function recordLaunchOutcome(
    launch: NonNullable<TabContext["launch"]>,
    outcome: NonNullable<NonNullable<TabContext["launch"]>["outcome"]>,
  ): boolean {
    if (conn.context?.launch !== launch) return false;
    if (conn.lease === "active") {
      conn.context.launch = undefined;
      return false;
    }
    launch.outcome = outcome;
    return true;
  }



  /** The tab's own per-chat draft for retention (contents never leave the host). */
  function draftOfChat(chatId: string): { kind: "absent"; revision: number } | { kind: "present"; text: string; revision: number } {
    const text = conn.viewContext.displayStore.draftOf(chatId);
    const revision = conn.viewContext.displayStore.draftRevisionOf(chatId);
    return text === "" ? { kind: "absent", revision } : { kind: "present", text, revision };
  }
  /** Human-readable consequence lines — identities only, never text. */
  function stopConsequences(capture: StopCapture): string[] {
    const lines: string[] = [];
    if (capture.turn.kind === "present") {
      lines.push(capture.turn.phase === "cancelling" ? "a cancellation is still in progress" : "a turn is still running");
    }
    if (capture.requests.length > 0) lines.push(`${capture.requests.length} pending request(s)`);
    if (capture.queue.length > 0) lines.push(`${capture.queue.length} queued message(s)`);
    if (capture.queueNext.length > 0) lines.push(`${capture.queueNext.length} message(s) about to send`);
    const background = backgroundRunningText(capture.background.length);
    if (background !== undefined) lines.push(background);
    // The unsent-text line describes only the RECEIVING
    // connection's own draft; another tab's presence never appears here.
    if (draftOfChat(capture.chatId).kind === "present") lines.push("unsent text in this tab is retained privately");
    if (capture.lifecycle !== "ready") lines.push(`the agent is ${capture.lifecycle}`);
    return lines;
  }

  /** Owner-only retained-work response after a successful retirement. */
  function postStopped(chatId: string, clearedQueued?: number, clearedNext?: number): void {
    const runtime = pendingRuntime();
    const recordId = conn.retainedStop.get(chatId);
    const record = runtime !== undefined && recordId !== undefined ? runtime.stoppedChats.stoppedRecord(conn.context!.token, recordId) : undefined;
    // The truthful queue clearance and the chat's failed
    // work ride every stop surface, live or resumed.
    const cleared = clearedQueued ?? runtime?.stoppedChats.stopClearedCount(chatId) ?? 0;
    const next = clearedNext ?? runtime?.stoppedChats.stopClearedNextCount(chatId) ?? 0;
    const failedWork = runtime !== undefined && runtime.failedWorkRows(chatId).length > 0;
    if (record === undefined) {
      send({
        t: "stop/stopped",
        chatId,
        recordId: null,
        draft: { kind: "absent" },
        transcriptItems: 0,
        clearedQueued: cleared,
        ...(next > 0 ? { clearedNext: next } : {}),
        failedWork,
      });
      return;
    }
    send({
      t: "stop/stopped",
      chatId,
      recordId: record.recordId,
      draft: record.draft.kind === "present" ? { kind: "present" } : { kind: "absent" },
      transcriptItems: record.transcript.items.length,
      clearedQueued: cleared,
      ...(next > 0 ? { clearedNext: next } : {}),
      failedWork,
    });
  }



  const {
    publishEffective, publishEffectiveEverywhere, settingsProjectionFor, publishSettingsEverywhere, publishSettingsScoped,
  } = createConfigurationBroadcast({ deps, conn, runSafely, postAgents });

  const configurationHandlers = createConfigurationHandlers({
    deps,
    send,
    log,
    runSafely,
    publishEffective,
    publishEffectiveEverywhere,
    sameAgentRemovalPlan,
    state: conn,
  });

  const launchConsentHandlers = createLaunchConsentHandlers({
    deps,
    send,
    log,
    runSafely,
    authorizedRuntime,
    consentPending,
    setSurface,
    state: conn,
    postWelcome,
    showConsentCard: consentSurface.showConsentCard,
    startGranted: consentSurface.startGranted,
    consentIsDurable: consentSurface.consentIsDurable,
    answerConsent: consentSurface.answerConsent,
    restoreChatView: consentSurface.restoreChatView,
    reconnectChatAfterConsent: consentSurface.reconnectChatAfterConsent,
  });

  const filesCapturedHandlers = createFilesCapturedHandlers({
    deps,
    capturedStore,
    tabId,
    send,
    post,
    log,
    runSafely,
    refusals: { projectPathField, capturedRefusal, capturedRetry, capturedCopyOutcome },
    displayedChildIdFor,
  });

  const settingsHandlers = createSettingsHandlers({
    deps,
    send,
    log,
    runSafely,
    settingsProjectionFor,
    publishSettingsEverywhere,
    publishSettingsScoped,
  });

  const diagnosticsHandlers = createDiagnosticsHandlers({
    deps,
    send,
    log,
    runSafely,
    state: conn,
  });

  const chatStopHandlers = createChatStopHandlers({
    deps,
    send,
    log,
    runSafely,
    authorizedRuntime,
    publishRoots,
    state: conn,
    draftOfChat,
    applyStopOutcome,
    presentResumedChat,
    centerOf,
    tabId,
  });

  const chatInteractionsHandlers = createChatInteractionsHandlers({
    deps,
    projectEvents: deps.projectEvents,
    tabId,
    send,
    log,
    runSafely,
    authorizedRuntime,
    postChildStaleNotice,
    postInteractions,
    postAuthCard,
    state: conn,
  });

  const chatTurnRecoveryHandlers = createChatTurnRecoveryHandlers({
    deps,
    send,
    post,
    log,
    runSafely,
    recoveryCtl,
    loadOverlays,
    authorizedRuntime,
    pendingRuntime,
    entryOf,
    postAgents,
    postTurnHealthNow,
    postRecovery,
    postRestart,
    showConsentCard: consentSurface.showConsentCard,
    setLoadOverlayState,
    presentLiveChat,
    requestReconnectConsent: consentSurface.requestReconnectConsent,
    activationPorts,
    ensureFactsSubscribed,
    ensureAuthSubscribed,
    viewportExtras,
    state: conn,
  });

  const receiptsHandlers = createReceiptsHandlers({
    post,
    authorizedRuntime,
    submissionIdentity,
    receiptOf,
    state: conn,
    draftOfChat,
    centerOf,
    tabId,
  });

  const failedStopHandlers = createFailedStopHandlers({
    send,
    log,
    runSafely,
    authorizedRuntime,
    postAttachments,
    state: conn,
    draftOfChat,
    descriptorOf,
  });

  const agentsDiscoveryHandlers = createAgentsDiscoveryHandlers({
    deps,
    agentsSession,
    log,
    titleOf: chatId => projections.headerOf(chatId)?.title,
    viewportExtras,
    send,
    post,
    runSafely,
    loadOverlays,
    seenOpenInFlight,
    tabId,
    centerOf,
    presentLiveChat,
    postAgents,
    activationPorts,
    ensureFactsSubscribed,
    ensureAuthSubscribed,
    state: conn,
  });

  const subagentControlHandlers = createSubagentControlHandlers({
    deps,
    send,
    authorizedRuntime,
    presentChild,
    presentLiveChat,
    postChildStaleNotice,
    childCancelEffect,
  });

  const overviewRootsHandlers = createOverviewRootsHandlers({
    deps,
    tabId,
    send,
    post,
    log,
    runSafely,
    childExpansion,
    idleGroupExpansion,
    authorizedRuntime,
    presentChild,
    presentLiveChat,
    publishRoots,
    scheduleRoots,
    state: conn,
    childRowsOf,
    bindProject,
    draftOfChat,
    applyStopOutcome,
  });

  const tabHandlers = createTabHandlers({
    deps,
    cloneTickets,
    tabId,
    presenter,
    send,
    post,
    log,
    state: conn,
    bindProject,
    unbindProject,
    holdsNoProjectState,
    setSurface,
    postWelcome,
    presentLiveChat,
    presentChild,
    draftOfChat,
    consentPending,
    consentMessage,
    postReceipts,
    resumeSurface,
    restoreChild,
    release: () => {
      endConnection();
      ws.close(1000, "Released");
    },
    headerOf,
    cachedOptionsFor,
    cachedCommandsFor,
    hiddenOptionsOf,
    viewportExtras,
    postInteractions,
    postAuthCard,
  });

  const chatComposerHandlers = createChatComposerHandlers({
    deps,
    ingress,
    send,
    post,
    log,
    runSafely,
    authorizedRuntime,
    publishRoots,
    state: conn,
    favoritesFor,
    centerOf,
    tabId,
    refuseSend,
    postAttachments,
    entryOf,
    descriptorOf,
    deliverSettledReceipt,
    receiptOf,
    submissionIdentity,
  });

  const messagesHandlers = createMessagesHandlers({
    centerOf: projectId => deps.messages?.existing(projectId),
    // "Details": the browser opens its own diagnostics drawer at the entry (the
    // renderer holds the ref and needs no round trip); the host only records that
    // the live message was asked about.
    actions: {
      details: message => log.debug(`channel: details requested for diagnostic #${message.diagnosticRef ?? "?"}`),
      // "Open chat": present the chat that raised the message in this tab (an unknown or closed chat changes nothing).
      openChat: message => {
        const chatId = chatOfMessage(message);
        const runtime = pendingRuntime();
        const application = runtime?.application();
        if (chatId === undefined || runtime === undefined || application?.registry.get(chatId) === undefined) return;
        presentLiveChat(runtime, application, chatId);
      },
    },
    log,
  });

  const agentsBrowseHandlers = createAgentsBrowseHandlers({
    projects: deps.projects, state: conn, post, bindProjectFacts, postAgents: () => postAgents(true),
  });

  const handlerModules: HandlerFamilyModules = {
    projectFeed: projectFeedHandlers,
    agentsBrowse: agentsBrowseHandlers,
    launchConsent: launchConsentHandlers,
    settings: settingsHandlers,
    filesCaptured: filesCapturedHandlers,
    configuration: configurationHandlers,
    diagnostics: diagnosticsHandlers,
    chatComposer: chatComposerHandlers,
    chatTurnRecovery: chatTurnRecoveryHandlers,
    chatInteractions: chatInteractionsHandlers,
    chatStop: chatStopHandlers,
    receipts: receiptsHandlers,
    overviewRoots: overviewRootsHandlers,
    subagentControl: subagentControlHandlers,
    agentsDiscovery: agentsDiscoveryHandlers,
    failedStop: failedStopHandlers,
    tab: tabHandlers,
    messages: messagesHandlers,
  };

  const dispatchBoundary = createDispatchBoundary({
    ...(deps.messages === undefined ? {} : { messages: deps.messages }),
    diagnostics: deps.ports.diagnostics,
    tabId,
    boundProjectId: () => conn.boundProjectId,
    post,
    log,
  });

  function dispatch(envelope: Record<string, unknown>): void {
    if (conn.lease !== "active") return;
    // Attachments belong to the root upload authority only. A
    // child-targeted send carrying ids is refused whole here, before the
    // shared validator collapses it into a generic restricted-intent reason.
    if (
      envelope.command === "chat/send"
      && envelope.childId !== undefined
      && Array.isArray(envelope.attachmentIds)
      && envelope.attachmentIds.length > 0
    ) {
      // The attachment reason stays, and the child shell (which
      // has no composer) still gets the one host sentence in its notice sink.
      refuseSend(envelope, "attachment-unrepresentable");
      maybeChildTargetRefusedNotice(envelope, hostState());
      return;
    }
    const hostView = hostState();
    const verdict: AuthorityVerdict = validateCommandAuthority(envelope, authorityFacts(), hostView);
    if (!verdict.ok) {
      logRefusedCommand(log, "channel: refused command", envelope, verdict.reason,
        chatId => pendingRuntime()?.application()?.registry.closedRecently(chatId) === true);
      answerRefusal(envelope, verdict.reason, hostView);
      return;
    }
    const authorized = verdict.command;
    const trace = describeUiCommand(envelope);
    if (trace !== undefined) log.debug(trace);
    // The validated project authority binds the connection once — a
    // later command for another project never rebinds it.
    // Never bind to a forged/unknown claim that a read carve-out let
    // through; the handler answers its refusal instead.
    if (authorized.target.kind !== "connection" && conn.boundProjectId === undefined && authorized.target.projectId !== null
      && deps.projects.get(authorized.target.projectId) !== undefined) {
      bindProject(authorized.target.projectId);
    }
    // A project-scoped command means this connection works with the project:
    // its configuration/settings broadcasts reach this tab from now on.
    if (authorized.target.kind !== "connection" && authorized.target.kind !== "clone") conn.receivesProjectBroadcasts = true;
    // 3B: the dispatcher boundary. A returned Failure is raised through the
    // project's MessageCenter; a throw or rejection becomes internal.unexpected
    // plus a diagnostics entry (never silent).
    dispatchBoundary.run(authorized.target, () => dispatchAuthorized(handlerModules, authorized, envelope));
  }

  /** Connection-level `app/reset-all`, and the quiesce gate while a reset runs.
   * Returns true when the frame was consumed. */
  function handleAppReset(value: Record<string, unknown>): boolean {
    const refuse = (reason: string): void => transmit({ t: "app/reset-refused", reason } satisfies HostMessage);
    if (value.command === APP_RESET_ALL_COMMAND) {
      const verdict = validateAppResetIntent(value);
      if (!verdict.accepted) { log.warn(`channel: refused reset-all (${verdict.reason})`); refuse(verdict.reason); return true; }
      if (deps.reset === undefined) { refuse("reset unavailable"); return true; }
      const started = deps.reset.start(verdict.intent.phrase, ws);
      if (!started.accepted) { log.warn(`channel: refused reset-all (${started.reason})`); refuse(started.reason); }
      return true;
    }
    // Quiesce: the app sends frames on its own (acks), so a refusal here would
    // surface in the initiating tab's dialog. Drop them; only a reset request is answered.
    if (deps.reset?.active() === true) return true;
    return false;
  }

  ws.on("message", (data, binary) => {
    let value: unknown;
    try { value = JSON.parse(data.toString()); } catch { ws.close(1008, "Invalid message"); return; }
    if (binary || !isPlainObject(value)) { ws.close(1008, "Invalid message"); return; }
    if (conn.lease === "active" && handleAppReset(value)) return;
    try {
      dispatch(value);
    } catch (error) {
      // A dispatch defect must never take the transport down — log truthfully
      // and keep the lease; the authority chain still refuses invalid work.
      log.error(`channel: dispatch failed (${error instanceof Error ? error.message : String(error)})`);
    }
  });
  // Revocation closes the socket (revoke() → ws.close); a closed WebSocket
  // emits no further messages, so no per-message lease re-check is needed
  // here. dispatch still re-checks the lease for the revoke-during-CLOSING
  // window.

  let ended = false;
  /** Transport close and `tab/release` free the lease only — chats/processes keep running. */
  function endConnection(): void {
    if (ended) return;
    ended = true;
    conn.lease = "disconnected";
    // A gone connection owns no sticky delivery slot (4C); the tab that
    // resumes raises its own from the receipts push.
    if (conn.focusedChatId !== "") statusSinkFor(conn.boundProjectId)?.clear(deliveryStatusKey(tabId, conn.focusedChatId));
    // Nor any other message addressed to this tab alone (tab.superseded, option and
    // attachment failures): its client is gone and the center would keep them forever.
    if (conn.boundProjectId !== undefined) deps.messages?.existing(conn.boundProjectId)?.clearTab(tabId);
    rootsPublisher.dispose();
    agentsPublisher.dispose();
    projectFeedHandlers.dispose();
    // Every discovery operation this connection retained is
    // released and its child retired; live chats and other tabs are untouched.
    runSafely("agents dispose", releaseConnectionState({ agentsSession, loadOverlays, seenOpenInFlight }));
    // The map is connection state. A socket close during a load does
    // NOT cancel it — the open (and its chat) belongs to the runtime.
    capturedStore.dropConnection(tabId);
    recoveryCtl.dispose();
    disposeChildDelivery();
    // A closed source revokes its tickets silently; the copy
    // of its private draft dies with it.
    cloneTickets.revokeSource(tabId);
    // Detach only this connection's lease. The tab context and
    // every chat/process/request it references outlive the socket. A closure
    // that no longer owns the context must never flip the shared view lease.
    if (conn.context !== undefined) {
      const store = deps.projects.get(conn.context.projectId)?.tabContexts();
      if (store?.detach(conn.context.token, owner) === true) {
        conn.context.viewContext.disconnect();
        // Its card messages go with it; a newer connection of this tab that already took
        // over (the detach was not ours) keeps the ones it raised itself.
        cardMessages.retire();
      }
    } else {
      cardMessages.retire();
    }
    teardownFactsSubscriptions(factsState, authSubscriptions, releaseBytesSubscription);
    disposeChildState();
  }
  ws.on("close", endConnection);
}
