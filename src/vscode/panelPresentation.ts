// The panel's chat and child presentation cluster out of createPanel:
// presentChat / presentChild (the view frames and their tails), childFactsOf
// (the one strip-field builder), onChatState (live lifecycle/turn pushes),
// postSessionMeta and the posting helpers/projections (attachments, restart,
// recovery, turn health, auth, interactions, queue, options, host state).
// Closure access is destructured from `ctx` at the top of the factory; the
// live attention controller and flow are read through getters. The child
// strip diff baseline lives in `ctx.childState`, a record owned by createPanel
// and shared by reference (the live child-facts patch reads it too).

import { createRestoreRollbackWatch } from "../presentation/restoreRollback.js";
import type { AuthAccountView, BackgroundItemView } from "../wire/protocol.js";
import type { PanelDeps } from "./panelTypes.js";
import type { ChatAggregate } from "../chat/chatTypes.js";
import type { ChatOpRouter } from "../chat/chatRegistry.js";
import type { ProjectFactEvent } from "../application/projectFacts.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import type { SessionOptionsView, SlashCommandView } from "../domain/acpProjection.js";
import type { ChatHeaderView, ChildFactsView, HostMessage } from "../wire/protocol.js";
import type { ChildNode, ChildSnapshot } from "../subagents/childNode.js";
import { PRIMARY_STATE_LABELS } from "../agentOverview/projection.js";
import type { ActivationOrigin, OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { AttentionController } from "../host/attentionController.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { ChatDisplayStore, FlowTransition, PanelFlowState } from "../wire/panelState.js";
import { visibleViewOf } from "../wire/panelState.js";
import { createChatViewPresenter, createSnapshotDelivery, showChatFrame, showChildFrame } from "../presentation/chatViewPresenter.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import { buildChildFacts } from "../host/childFactsView.js";
import { clearFieldFailures } from "../messages/optionFailures.js";
import type { PartialFormValues } from "../application/partialForms.js";
import { unreachableChildFacts, unreachableChildRecoveryFrame } from "../presentation/unreachableChild.js";
import { backgroundFactOf } from "../presentation/backgroundText.js";
import { turnHealthFrame } from "../presentation/turnHealth.js";
import {
  projectChatCommands,
  projectChatInteractions,
  projectChatOptions,
  projectQueuedPrompts,
  accountFactOf,
  forkFactOf,
  sendNowFactsOf,
} from "../presentation/chatSemantics.js";
import { hiddenOptionsForAgent } from "../discovery/catalog.js";
import { recoveryKindOf as recoveryKindOfBinding } from "../host/recoveryProjection.js";
import { projectPanelHostState, rowChildIdsByChat } from "../application/panelHostState.js";
import { authMethodsView } from "../wire/authMethodsView.js";
import { syncAuthMessage } from "../messages/cardMessages.js";
import type { AuthCardState } from "../messages/catalog.js";
import type { StatusSink } from "../messages/deliveryMessages.js";
import type { PanelHostState, PanelViewName } from "../wire/intentValidator.js";
import type { ChatViewContext } from "../application/viewContext.js";
import type { createConversationRecovery } from "../host/conversationRecovery.js";
import type { createAgentManagementController } from "../webview/agentManagementController.js";
import type { LaunchState, RecoveryState } from "./panelTypes.js";

/** The child strip facts last posted for the DISPLAYED
 * child, seeded by every activation/re-present. Timeline-only frames
 * compare against it and post nothing. `unavailable` rides alongside (it
 * is structural, not a fact) so enter/leave can be detected host-side. */
export type ChildPresentationState = {
  lastPostedFacts:
    | { chatId: string; childId: string; facts: ChildFactsView; unavailable: boolean }
    | undefined;
};

export type PanelPresentationCtx = {
  readonly deps: PanelDeps;
  readonly childState: ChildPresentationState;
  readonly messageCenter: MessageCenter;
  readonly presenter: ReturnType<typeof createChatViewPresenter>;
  readonly operationDelivery: ReturnType<typeof createSnapshotDelivery<Extract<ProjectFactEvent, { type: "aggregate"; seam: "emit" | "onChildOp" }>>>;
  readonly launch: LaunchState;
  readonly display: ChatDisplayStore;
  readonly coordinator: OverviewCoordinator;
  readonly opRouter: ChatOpRouter;
  readonly attention: AttentionController;
  readonly recoveryState: RecoveryState;
  readonly panelInitiatedClose: Set<string>;
  readonly recoveryCtl: ReturnType<typeof createConversationRecovery>;
  readonly attachmentNotices: Map<string, { id: string; name: string; text: string }[]>;
  readonly statusSink: StatusSink;
  readonly viewContext: ChatViewContext;
  readonly mgmt: ReturnType<typeof createAgentManagementController>;
  /** The live flow record (createPanel reassigns it on every transition). */
  readonly flow: PanelFlowState;
  /** The live composer height (createPanel's `let`). */
  readonly composerHeight: number;
  focusedChatId(): string;
  applyFlow(transition: FlowTransition, expectEpoch?: number): boolean;
  post(frame: HostMessage): void;
  updateLoadOverlayKey(): void;
  focusChat(chatId: string, origin?: ActivationOrigin): void;
  showWelcome(): void;
  ui(): { view: PanelViewName; chatId: string };
  displayedTarget():
    | { chatId: string; childId: string; kind: "child" }
    | { chatId: string; kind: "root" }
    | undefined;
  refreshWelcome(): void;
};

export function createPanelPresentation(ctx: PanelPresentationCtx) {
  const rollbackWatch = createRestoreRollbackWatch();
  const {
    deps, childState, messageCenter, presenter, operationDelivery, launch, display, coordinator, opRouter,
    recoveryState, panelInitiatedClose, recoveryCtl, attachmentNotices, statusSink, viewContext, mgmt,
    focusedChatId, applyFlow, post, updateLoadOverlayKey, focusChat, showWelcome,
    ui, displayedTarget, refreshWelcome,
  } = ctx;

  /** The restricted child Chat view — zero-RPC replay of
   * the child node's own snapshot through the existing display machinery.
   * Forbidden controls are physically omitted (no tail pushes for queued
   * prompts/attachments/auth/recovery/turn/turn-health); the ROOT path
   * (markDisplayed) is never used for children — the child's
   * unread is cleared through coordinator.markChildDisplayed (strict child predicate). */
  function presentChild(chatId: string, childId: string): void {
    // The child view clears the previous view's field failures too (4B).
    const previous = focusedChatId();
    if (previous !== "") clearFieldFailures(messageCenter, previous);
    clearFieldFailures(messageCenter, chatId);
    presenter.installSnapshot(operationDelivery, () => {
    const entry = deps.registry.get(chatId);
    if (!entry) return;
    const strip = childFactsOf(chatId, childId);
    if (strip === undefined) {
      presentUnreachableChild(chatId, childId, entry.cwd, displayTitle(chatId, entry.agentName));
      return; // unannounced/retired child: the navigable unreachable view, never a silent no-op
    }
    launch.launcher = undefined;
    applyFlow({ t: "show-child", chatId, childId });
    post(showChildFrame({ chatId, childId, cwd: entry.cwd, facts: strip.facts, unavailable: strip.unavailable }));
    // Seed the diff baseline from exactly what the view
    // posted — an empty baseline would make the next unchanged frame post.
    childState.lastPostedFacts = {
      chatId,
      childId,
      facts: strip.facts,
      unavailable: strip.unavailable,
    };
    const { node, snapshot: snap } = strip;

    // The child's own rev + the child view-state unread slot for the scroll.
    const firstUnseen = node.viewState().unreadMarker ?? null;
    coordinator.markChildDisplayed(chatId, childId); // Strict child-displayed clear
    presenter.postSnapshot(operationDelivery, post, () => opRouter.snapshottedChild(chatId, childId, snap.rev), chatId, snap, firstUnseen, childId);
    postChildInteractions(chatId, childId); // The child's own card set rides the child view tail
    ctx.attention?.evaluate(); // The displayed view just changed
    });
  }

  /** A vanished child answers with the navigable unreachable view the server
   * posts (shared facts and banner copy): no snapshot, no node to read. */
  function presentUnreachableChild(chatId: string, childId: string, cwd: string, rootTitle: string): void {
    launch.launcher = undefined;
    applyFlow({ t: "show-child", chatId, childId });
    const facts = unreachableChildFacts(rootTitle, chatId);
    post(showChildFrame({ chatId, childId, cwd, facts, unavailable: true }));
    childState.lastPostedFacts = { chatId, childId, facts, unavailable: true };
    postChildInteractions(chatId, childId);
    post(unreachableChildRecoveryFrame(chatId, childId));
    ctx.attention?.evaluate(); // The displayed view just changed
  }

  /** The ONE strip-field builder — presentChild's activation
   * payload and the live child-facts patch both consume it, so they cannot
   * drift. Field construction is the shared host builder; this seam
   * only gathers the host facts it takes. Returns undefined when the row or
   * node is missing (unannounced/retired). */
  function childFactsOf(
    chatId: string,
    childId: string,
  ): { facts: ChildFactsView; unavailable: boolean; node: ChildNode; snapshot: ChildSnapshot } | undefined {
    const entry = deps.registry.get(chatId);
    if (!entry) return undefined;
    // An idle-grouped branch stays inspectable — its row
    // moved out of the main partition into the parent's idleRows, so child
    // presentation reads every branch through the flatten helper.
    const row = flattenSubagentRows(entry.chat.subagentTree() ?? { rootChatId: chatId, groups: [] })
      .find((r) => r.childId === childId);
    const node = entry.chat.childNodes().find((n) => n.childId === childId);
    if (row === undefined || node === undefined) return undefined;
    const { facts, unavailable } = buildChildFacts({
      rootChatId: chatId,
      rootTitle: displayTitle(chatId, entry.agentName),
      row,
      node,
      bindingState: entry.chat.state().binding.state,
    });
    return { facts, unavailable, node, snapshot: node.snapshot() };
  }

  /** focusChat's presentation body (CoordinatorView.activate). */
  function presentChat(chatId: string): void {
    const entry = deps.registry.get(chatId);
    if (!entry) return;
    // A presented chat starts without the previous view's field failures (4B).
    const previous = focusedChatId();
    if (previous !== "") clearFieldFailures(messageCenter, previous);
    clearFieldFailures(messageCenter, chatId);
    presenter.installSnapshot(operationDelivery, () => {
    launch.launcher = undefined; // §10.1: a presented conversation retires the launcher
    applyFlow({ t: "show-chat", chatId });
    const anchor = display.anchorOf(chatId);
    deps.chatService.claimDraft(chatId, display);
    const draft = display.draftOf(chatId);
    post(showChatFrame({
      chatId,
      cwd: entry.cwd,
      showUnseenMarker: true,
      draft: draft || null,
      anchorItemId: anchor?.anchorItemId ?? null,
      pinned: anchor?.pinned ?? false,
      usage: entry.chat.latestUsage() ?? null,
      bannerTitle: displayTitle(chatId, entry.agentName),
      header: headerOf(chatId),
      autoApprove: entry.chat.autoApprove() ?? false,
      availableCommands: commandsOf(chatId, entry.chat),
      sessionOptions: optionsOf(chatId, entry.chat),
      ...favoritesOf(entry.agentName),
      loadInProgress: display.isLoading(chatId),
      loadLabel: display.loadLabelOf(chatId),
      composerHeight: ctx.composerHeight,
    }));
    updateLoadOverlayKey();
    const snap = deps.facts.snapshot(chatId) ?? entry.chat.snapshot();

    // The coordinator clears the flag only when this chat
    // is displayed in a VISIBLE Chat with its snapshot installed; the
    // firstUnseen slot still rides the snapshot for the scroll.
    const firstUnseen = coordinator.markDisplayed(chatId)?.firstItemId ?? null;
    presenter.postSnapshot(operationDelivery, post, () => opRouter.snapshotted(chatId, snap.rev), chatId, snap, firstUnseen);
    const state = entry.chat.state();
    presenter.replayTurn(chatId, state, headerOf(chatId)?.stateWord ?? null, deps.setTurnInProgress, post);
    presenter.replay({
      auth: () => postAuthCard(chatId),
      interactions: () => postInteractions(chatId),
      queue: () => postQueuedPrompts(chatId),
      attachments: () => postAttachments(chatId),
      attention: () => {
        ctx.attention?.evaluate();
        if (recoveryState.pendingNewSessionChatId !== undefined && recoveryState.pendingNewSessionChatId !== chatId) {
          recoveryState.pendingNewSessionChatId = undefined;
        }
      },
      recovery: () => postRecovery(chatId),
      restart: () => postRestart(chatId),
      health: () => postTurnHealth(chatId),
    });
    });
  }

  type ChatStateFacts = {
    lifecycle: LifecycleState;
    turn: TurnState;
    binding?: SessionBinding;
    turnIdentity?: TurnIdentity;
    background?: readonly BackgroundItemView[];
    sendNowOffered?: boolean;
    sendNowDefault?: boolean;
    forkOffered?: boolean;
    account?: AuthAccountView | null;
  };

  function postTurn(chatId: string, state: ChatStateFacts): void {
    // The background work rides the same live state push.
    const background = backgroundFactOf(state.background);
    if (background.backgroundText.length > 0) hadBackground.add(chatId);
    const chat = deps.registry.get(chatId)?.chat;
    post({
      t: "turn",
      chatId,
      phase: state.turn.phase,
      ready: state.lifecycle.phase === "ready",
      stateWord: headerOf(chatId)?.stateWord ?? null,
      ...(hadBackground.has(chatId) ? background : {}),
      // The captured-cancel target rides the turn facts.
      identity: state.turnIdentity?.status === "active"
        ? { generation: state.turnIdentity.generation, turnToken: state.turnIdentity.turnToken }
        : null,
      ...sendNowFactsOf(chat, state),
      ...forkFactOf(state),
      ...accountFactOf(state),
    });
    deps.setTurnInProgress(
      state.turn.phase === "running" ||
        state.turn.phase === "waiting" ||
        state.turn.phase === "cancelRequested",
    );
  }

  /** Install one fresh base for the focused chat after a crash interrupted a
   * restoring generation (the server's presentResumedChat equivalent). */
  function representRestoredChat(chatId: string): void {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return;
    presenter.installSnapshot(operationDelivery, () => {
      const snap = deps.facts.snapshot(chatId) ?? entry.chat.snapshot();
      presenter.postSnapshot(operationDelivery, post, () => opRouter.snapshotted(chatId, snap.rev), chatId, snap, null);
    });
    const state = entry.chat.state();
    presenter.replayTurn(chatId, state, headerOf(chatId)?.stateWord ?? null, deps.setTurnInProgress, post);
    postInteractions(chatId);
    postQueuedPrompts(chatId);
    postAttachments(chatId);
    postSessionMeta(chatId);
    postAuthCard(chatId);
    postRecovery(chatId);
    postRestart(chatId);
    postTurnHealth(chatId);
    ctx.attention?.evaluate();
  }

  function onChatState(chatId: string, state: ChatStateFacts): void {
    // Unread flagging for unseen lifecycle flips is the
    // coordinator's decision (it interposes on this seam); the panel keeps
    // the strip/turn/overlay presentation. Stderr and crash rows arrive as
    // hostAppend envelopes, so the emit seam sees those.
    if (
      rollbackWatch.rolledBack(chatId, state)
      && chatId === focusedChatId()
      && visibleViewOf(ctx.flow.flow).view === "show-chat"
    ) {
      representRestoredChat(chatId);
      return;
    }
    if (chatId === focusedChatId() && visibleViewOf(ctx.flow.flow).view === "show-chat") {
      postRecovery(chatId);
      postRestart(chatId); // Offer follows the turn phase
      // Capability settles (null → record) during
      // establishment AFTER presentChat already pushed supported:null —
      // repush so the Attach affordance appears without a chat switch.
      postAttachments(chatId);
    }
    if (state.lifecycle.phase === "closed") {
      coordinator.settleCloseConfirmation(chatId);
      // Ownership at close time: the chat still holds registry focus (natural
      // exit) or held the visible chat view while the registry already
      // dropped it (external close).
      const ownedAtClose =
        chatId === focusedChatId() ||
        (visibleViewOf(ctx.flow.flow).view === "show-chat" &&
          visibleViewOf(ctx.flow.flow).chatId === chatId &&
          deps.registry.get(chatId) === undefined);
      if (ownedAtClose && !panelInitiatedClose.has(chatId)) {
        post({ t: "turn", chatId, phase: state.turn.phase, ready: false });
        deps.setTurnInProgress(false);
        void deps.registry.close(chatId); // idempotent: stop() is a no-op after teardown
        // Mirror doClose — a survivor keeps the view instead of
        // stranding the user on welcome with the registry focused elsewhere.
        const next = coordinator.neighborAfter(chatId); // §7.4
        if (next) focusChat(next);
        else showWelcome(); // Back to welcome after close
      }
      return;
    }
    // Detach semantics: once the registry no longer focuses this chat
    // (close pre-removal, reconnect teardown), its events settle nothing here.
    if (chatId !== focusedChatId()) return;
    postTurn(chatId, state);
    // Crashed stays derived from the registry entry (the crash item +
    // Reconnect own the chat view).
  }

  /** The focused chat's live meta frame; carries the host-resolved display
   * defaults so every untouched open scope re-seeds from them. */
  function postSessionMeta(chatId: string): void {
    const entry = deps.registry.get(chatId);
    if (!entry) return;
    post({
      t: "session-meta",
      chatId,
      bannerTitle: displayTitle(chatId, entry.agentName),
      header: headerOf(chatId),
      usage: entry.chat.latestUsage() ?? null,
      availableCommands: commandsOf(chatId, entry.chat),
      sessionOptions: optionsOf(chatId, entry.chat),
      autoApprove: entry.chat.autoApprove() ?? false,
    });
  }

  function postAttachments(chatId: string): void {
    const entry = deps.registry.get(chatId);
    // Derived from the owning connection's initialize record only
    // plus the picker port's existence — text + resource_link
    // are protocol baseline, so a known record means usable support.
    const supported =
      deps.pickAttachments === undefined || entry === undefined
        ? false
        : entry.chat.promptCapabilities() === null
          ? null
          : true;
    // A pasted image on a promptImage=false connection
    // gets a persistent note + per-chip error on every push — recomputed
    // here so removing the last image clears both, send or not.
    const capsOf = (): { image: boolean; audio: boolean; embeddedContext: boolean } | null =>
      typeof entry?.chat.promptCapabilities === "function" ? entry.chat.promptCapabilities() : null;
    const caps = capsOf();
    const drafts = display.attachmentsOf(chatId);
    const imageUnsupported = caps !== null && caps.image !== true &&
      drafts.some((a) => "imageBytes" in a || ("kind" in a && a.kind === "image"));
    post({
      t: "chat-attachments",
      chatId,
      supported,
      ...(imageUnsupported ? { imageUnsupported: true } : {}),
      attachments: drafts.map((a) => ({
        id: a.id,
        name: a.name,
        ...(a.size !== undefined ? { size: a.size } : {}),
        ...("imageBytes" in a ? { image: true } : {}),
        ...(!("imageBytes" in a) && "kind" in a && a.kind === "image" ? { image: true } : {}),
        ...(("imageBytes" in a || ("kind" in a && a.kind === "image")) && imageUnsupported && a.sendError === undefined
          ? { error: `Couldn't attach ${a.name}: this agent does not support images.` }
          : {}),
        ...(a.sendError !== undefined ? { error: `Couldn't attach ${a.name}: ${a.sendError}.` } : {}),
      })),
      ...(attachmentNotices.get(chatId) ?? []).length > 0
        ? { notices: attachmentNotices.get(chatId) }
        : {},
    });
  }

  /** The chat's recovery truth comes from the shared pure projector;
   * this wrapper only resolves the chat's current binding. */
  function recoveryKindOf(chatId: string): ReturnType<typeof recoveryKindOfBinding> {
    return recoveryKindOfBinding(deps.registry.get(chatId)?.chat.state().binding);
  }

  /** The armed Restart confirmation projection for the
   * named chat; an unarmed push withdraws the renderer's card. */
  function postRestart(chatId: string): void {
    const entry = deps.registry.get(chatId);
    post({
      t: "restart",
      chatId,
      agentName: entry?.agentName ?? "",
      agentDisplayName:
        (entry && deps.catalog().find((e) => e.name === entry.agentName)?.agentDefinition.displayName) ??
        entry?.agentName ??
        "",
      cwd: entry?.cwd ?? "",
      ...(recoveryCtl.pendingRestart()?.chatId === chatId ? { confirmRestart: true } : {}),
    });
  }

  /** The named chat's inactivity health push. The aggregate is
   * the one source for both the stall detail and the dismissed fact, so a
   * recreation or re-presentation can never project a stale local map. */
  function postTurnHealth(chatId: string): void {
    const chat = deps.registry.get(chatId)?.chat;
    post(turnHealthFrame(chatId, chat));
  }

  /** Full recovery card push for the named chat ("none" dismisses). */
  function postRecovery(chatId: string): void {
    const entry = deps.registry.get(chatId);
    const kind = recoveryKindOf(chatId);
    post({
      t: "recovery",
      chatId,
      kind,
      agentName: entry?.agentName ?? "",
      agentDisplayName:
        (entry && deps.catalog().find((e) => e.name === entry.agentName)?.agentDefinition.displayName) ??
        entry?.agentName ?? "",
      cwd: entry?.cwd ?? "",
      ...(kind !== "none" && recoveryState.pendingNewSessionChatId === chatId ? { confirmNewSession: true } : {}),
    });
  }

  /** Title precedence: customTitle ?? sessionTitle ?? agent
   * display name — owned by the coordinator. */
  function displayTitle(chatId: string, agentName: string): string {
    return coordinator.titleOf(chatId, agentName);
  }

  /** Chats that ever reported background work. Only these carry the
   *  key on turn frames (so a removal always arrives); v1 never gains it. */
  const hadBackground = new Set<string>();

  /** The Chat header's shared title/state projection — one
   * source (the coordinator's card snapshot), never a private derivation. */
  function headerOf(chatId: string): ChatHeaderView | null {
    const card = coordinator.snapshot().cards.find((c) => c.chatId === chatId);
    if (card === undefined) return null;
    const background = backgroundFactOf(deps.registry.get(chatId)?.chat.state().background);
    if (background.backgroundText.length > 0) hadBackground.add(chatId);
    return {
      title: card.title,
      agent: card.agentDisplayName,
      directoryLabel: card.directoryLabel,
      directory: card.directoryFull,
      stateWord: PRIMARY_STATE_LABELS[card.primary],
      // v1 byte identity: the field exists only when v2 actually reported
      // background work (empty is omitted, not sent as a new key).
      ...(background.backgroundText.length > 0 ? background : {}),
      ...forkFactOf(deps.registry.get(chatId)?.chat.state()),
      ...accountFactOf(deps.registry.get(chatId)?.chat.state()),
    };
  }

  /**
   * The options a chat renders — the captured view always
   * wins; a provisional chat (nothing captured yet) consumes the per-agent
   * cache and renders exactly as if the values had arrived live. The service still
   * validates every pick against the actual state on establishment.
   */
  function optionsOf(chatId: string | undefined, chat: ChatAggregate | undefined): SessionOptionsView | null {
    const agentName = chatId !== undefined ? deps.registry.get(chatId)?.agentName : undefined;
    return projectChatOptions(
      chat,
      agentName !== undefined ? deps.cachedOptions?.(agentName) : undefined,
      hiddenOptionsForAgent(deps.catalog(), agentName),
    );
  }

  /**
   * The commands a chat completes — the captured view
   * always wins; a provisional chat (nothing advertised yet) seeds from the
   * per-agent cache so '/' completes before the first send. null means
   * "not yet known" (never-cached agent), distinct from a live [].
   */
  function commandsOf(chatId: string | undefined, chat: ChatAggregate | undefined): SlashCommandView[] | null {
    return projectForAgent(chatId, chat, deps.cachedCommands, projectChatCommands);
  }

  /** Resolve the agent key once, then let the shared projection prefer the captured view. */
  function projectForAgent<T>(
    chatId: string | undefined,
    chat: ChatAggregate | undefined,
    cached: ((agentName: string) => T | undefined) | undefined,
    project: (chat: ChatAggregate | undefined, cached: T | undefined) => T | null,
  ): T | null {
    const agentName = chatId !== undefined ? deps.registry.get(chatId)?.agentName : undefined;
    return project(chat, agentName !== undefined ? cached?.(agentName) : undefined);
  }

  /** The agent's favorite set for the show-chat payloads; absent-safe. */
  function favoritesOf(agentName: string): { modelFavorites?: Record<string, readonly string[]> } {
    if (deps.modelFavorites === undefined) return {};
    return { modelFavorites: deps.modelFavorites.forAgent(agentName) };
  }

  /** The current starting display modes, on their own: no per-chat state rides along. */
  function postDisplayDefaults(): void {
    if (!deps.displayDefaults) return;
    post({ t: "display-defaults", displayDefaults: deps.displayDefaults() });
  }

  /** The busy-send setting changed: re-push the live turn and queue frames
   * that carry the composer's Send now default to the displayed chat. */
  function postBusySendModeChanged(): void {
    const chatId = focusedChatId();
    if (chatId === "" || visibleViewOf(ctx.flow.flow).view !== "show-chat") return;
    const chat = deps.registry.get(chatId)?.chat;
    if (chat === undefined) return;
    postTurn(chatId, chat.state());
    postQueuedPrompts(chatId);
  }

  /** Host-owned snapshot validated against every inbound intent: this host's facts, projected once by the shared function. */
  function hostState(): PanelHostState {
    const current = ui();
    const target = displayedTarget();
    return projectPanelHostState(
      {
        view: current.view,
        viewChatId: current.chatId,
        selectedChatId: focusedChatId(),
        displayedChildId: target?.kind === "child" ? target.childId : undefined,
        openChatIds: deps.registry.all().map((entry) => entry.chatId),
        chatOf: (chatId) => deps.registry.get(chatId)?.chat,
        stateOf: (chatId) => {
          const state = deps.registry.get(chatId)?.chat.state();
          return state === undefined ? undefined : { lifecycle: state.lifecycle, binding: state.binding };
        },
        cachedOptionsOf: (chatId) => {
          const agentName = deps.registry.get(chatId)?.agentName;
          return agentName === undefined ? undefined : deps.cachedOptions?.(agentName);
        },
        hiddenOptionsOf: (chatId) => {
          const agentName = deps.registry.get(chatId)?.agentName;
          return hiddenOptionsForAgent(deps.catalog(), agentName);
        },
        describeAuth: (chatId) => deps.auth?.describe(chatId),
        childIdsByChat: () => rowChildIdsByChat(deps.registry.all()),
        pendingCloseChatId: coordinator.pendingCloseChatId(),
        isLoading: (chatId) => display.isLoading(chatId),
        restartOffered: (chatId) => recoveryCtl.restartOffered(chatId),
        pendingRestartChatId: recoveryCtl.pendingRestart()?.chatId,
        armedNewSessionChatId: recoveryState.pendingNewSessionChatId,
        pendingForm: mgmt.pendingFormState(),
        pendingRemoveAgent: mgmt.pendingRemoveAgentName(),
        launcher: launch.launcher === undefined ? undefined : { cwdDir: launch.launcher.cwdDir, returnChatId: launch.launcher.returnChatId },
      },
    );
  }

  function authCardFlow(chatId: string): { state: AuthCardState } | undefined {
    const flow = deps.auth?.describe(chatId);
    return flow === undefined ? undefined : { state: flow.state };
  }

  /** Post the auth card state for the named chat ("none" dismisses). */
  function postAuthCard(chatId: string): void {
    const flow = deps.auth?.describe(chatId);
    const entry = deps.registry.get(chatId);
    const methods = authMethodsView(entry?.chat.authMethods() ?? []);
    post({ t: "auth", chatId, state: flow?.state ?? "none", methods });
  }

  /** Post the pending interaction card set for the named chat (full
   * state push; empty array dismisses). postAuthCard shape — reload replay
   * rides focusChat, so hiding/reloading never cancels a pending request. */
  function postInteractions(chatId: string): void {
    postForms(chatId);
  }

  /** The child view's card push — exactly the displayed
   * child's frozen set (pending + settled audit), full-state shape. */
  function postChildInteractions(chatId: string, childId: string): void {
    postForms(chatId, childId);
  }

  /** Re-post the focused chat's pending cards for the current view (root or
   * the displayed child). */
  function repostFocusedInteractions(chatId: string): void {
    if (chatId !== focusedChatId()) return;
    const view = visibleViewOf(ctx.flow.flow).view;
    if (view === "show-chat") postInteractions(chatId);
    else if (view === "show-child" && ctx.flow.flow.t === "show-child") postChildInteractions(chatId, ctx.flow.flow.childId);
  }

  function postForms(chatId: string, childId?: string): void {
    const projection = projectChatInteractions(chatId, deps.registry.get(chatId)?.chat, childId);
    const partialForms: Record<string, PartialFormValues> = {};
    for (const card of projection.interactions) {
      const saved = viewContext.partialForm({ chatId, childId, interactionId: card.interactionId });
      if (saved.kind === "present") partialForms[card.interactionId] = saved.values;
    }
    post({ ...projection, partialForms });
  }

  /** Post the queued-prompt projection for the named chat
   * (full-state push, postInteractions shape). Called on change AND in the
   * presentChat tail — live/reload/session-load render identically by
   * construction; no "queued" timeline row ever exists. */
  function postQueuedPrompts(chatId: string): void {
    const chat = deps.registry.get(chatId)?.chat;
    const projection = chat?.queuedProjection() ?? { count: 0, items: [] };
    post(projectQueuedPrompts(chatId, projection, sendNowFactsOf(chat)));
  }

  /** AuthController onFlowChange sink — posts the card when the flow's chat is shown. */
  function handleAuthFlowChange(chatId: string): void {
    // The sign-in headline follows the flow of every chat, shown or not (decision 1: a hidden
    // panel still needs the native notification).
    syncAuthMessage(statusSink, chatId, authCardFlow(chatId));
    ctx.attention?.evaluate(); // Auth-flow changes are sign-in attention events
    if (ui().view === "welcome") {
      refreshWelcome();
      return;
    }
    if (ui().view === "show-chat" && chatId === focusedChatId()) postAuthCard(chatId);
  }

  return { presentChat, presentChild, childFactsOf, onChatState, postTurn, postSessionMeta, postAttachments, recoveryKindOf, postRestart, postTurnHealth, postRecovery, displayTitle, optionsOf, commandsOf, favoritesOf, postDisplayDefaults, postBusySendModeChanged, hostState, postInteractions, postChildInteractions, postQueuedPrompts, repostFocusedInteractions, handleAuthFlowChange };
}
