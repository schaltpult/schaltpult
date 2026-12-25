// Host-side webview panel controller. Owns the postMessage
// bridge (outbound render/view-state only; inbound allow-listed intents with
// id validation against host state), the CSP'd HTML shell, and the
// welcome → consent → cwd → chat flow. All chat state stays host-side.

import { describeUiCommand, logRefusedCommand } from "../wire/intentTrace.js";
import * as vscode from "vscode";
import type { ChatAggregate } from "../chat/chatTypes.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import { optionNameFor } from "../presentation/sessionOptionName.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import { assertUnhandled } from "../protocol/intentSurface.js";
import type { PanelDeps, PanelHandle } from "./panelTypes.js";
import type { IntentHandler } from "./handlers/types.js";
import { createChatHandlers, type ChatHandlerCtx } from "./handlers/chat.js";
import { createChildHandlers, type ChildHandlerCtx } from "./handlers/child.js";
import { createMessageHandlers, type MessageHandlerCtx } from "./handlers/message.js";
import { createToolHandlers, type ToolHandlerCtx } from "./handlers/tool.js";
import { createUiHandlers, type UiHandlerCtx } from "./handlers/ui.js";
import { createWebviewHandlers, type WebviewHandlerCtx } from "./handlers/webview.js";
import { createComposerHandlers, type ComposerHandlerCtx } from "./handlers/composer.js";
import { createRecoveryHandlers, type RecoveryHandlerCtx } from "./handlers/recovery.js";
import { createPanelPresentation, type ChildPresentationState } from "./panelPresentation.js";
import { withPart } from "../presentation/messageParts.js";
import { MESSAGE_CAP } from "../client/composerSubmission.js";
import { createPanelClose } from "./panelClose.js";
import {
  createWelcomeHandlers,
  type WelcomeHandlerCtx,
} from "./handlers/welcome.js";
import { createChatViewPresenter, createSnapshotDelivery, subscribeChatOperations } from "../presentation/chatViewPresenter.js";
import { captureChatStop, createStopGuard, type StopCapture } from "../application/stopGuard.js";
import { createViewContext } from "../application/viewContext.js";
import {
  armRestartGuarded,
  restartRefusedNotice,
  runRestartPort,
} from "../application/chatCommands.js";
import type { LaunchState, PanelUiState, RecoveryState } from "./panelTypes.js";
import {
  validatePanelIntent,
  type IntentCommand,
  type PanelIntent,
  type PanelViewName,
} from "../wire/intentValidator.js";
import { createViewStateTracker } from "../wire/viewStateTracker.js";
import { projectCatalog } from "../wire/interactionPresenter.js";
import { createConversationRecovery, observeRecoverableChat } from "../host/conversationRecovery.js";
import {
  applyFlowTransition,
  initialPanelFlow,
  visibleViewOf,
  type FlowTransition,
  type PanelFlowState,
} from "../wire/panelState.js";
import { restoreSubmission } from "../attachments/attachmentDraft.js";
import { createAttachmentNoticeLedger } from "../messages/attachmentNoticeLedger.js";
import { createOverviewCoordinator, type ActivationOrigin } from "../agentOverview/coordinator.js";
import { carriesDisplayDefaults } from "../wire/visibilityMode.js";
import type {
  ChildFactsView,
  HostMessage,
} from "../wire/protocol.js";
import { fieldsOf } from "../util/guards.js";
import { createPanelSurface, type SurfaceState } from "./panelSurface.js";
import { createPanelChatStart } from "./panelChatStart.js";
import { createPanelAgentManagement } from "./panelAgentManagement.js";
import { createPanelCommands } from "./panelCommands.js";
import { clearRetiredChatScopes, createMessageCenter } from "../messages/messageCenter.js";
import { chatBadgeFor } from "./chatBadge.js";
import { createCardObserver } from "../messages/cardMessages.js";
import { chatOfMessage, dispatchMessageAction } from "../messages/messageActions.js";
import type { MessageActionTable } from "../messages/messageActions.js";
import { errorSummary, failureDiagnosticText, raiseFailure, raiseUnexpected, runBoundary } from "../messages/boundary.js";
import type { BoundarySink } from "../messages/boundary.js";
import type { Failure } from "../messages/failure.js";
import type { MessageScope } from "../messages/model.js";
import {
  optionFailure,
  optionFailureKey,
  raiseFieldFailure,
} from "../messages/optionFailures.js";
import {
  deliveryStatusKey,
  hostStatusSink,
  provesTurnUnderWay,
} from "../messages/deliveryMessages.js";
import { createPanelNoticePort } from "./panelNotices.js";
import { createPanelAttention } from "./panelAttention.js";
import { createPanelToolGlue } from "./panelTools.js";
import { createWorkspaceDismissals } from "../messages/workspaceDismissals.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";


const PANEL_VIEW_ID = "schaltpult.chat.view";

// --- Inbound intent dispatch (8G2) -------------------------------------------
//
// One handler per IntentCommand, keyed by the same union the validator accepts.
// CommandsMatch already ties IntentCommand to PANEL_COMMANDS; these guards add
// the missing PANEL_COMMANDS ↔ PanelIntent pair.

const everyCommandHasIntent:
  Exclude<IntentCommand, PanelIntent["command"]> extends never ? true : never = true;
const noStrayIntent:
  Exclude<PanelIntent["command"], IntentCommand> extends never ? true : never = true;
void everyCommandHasIntent;
void noStrayIntent;

// --- Wire protocol (host → webview). Mirrored as plain shapes in main.ts. ---
// Types live in protocol.ts, authorization in intentValidator.ts (pure, testable).

// --- Deps ---


export function createPanel(
  context: vscode.ExtensionContext,
  deps: PanelDeps,
): PanelHandle {
  const surface: SurfaceState = {
    view: undefined,
    surfaceListeners: [],
    dormantView: undefined,
    viewVisibleHint: true,
    pendingStateClear: undefined,
  };
  /** Explicit visible flow — a discriminated fact separate
   * from registry focus (updated at host transitions, never inferred
   * from renderer HTML or command membership). */
  let flow: PanelFlowState = initialPanelFlow;
  const viewState = createViewStateTracker(() => ({
    t: "view" as const,
    view: "welcome" as const,
    catalog: catalogSnapshot(),
  }));
  // The host MessageCenter (messages refactor 3A): sticky messages are rebuilt from
  // host state, only dismissals are saved (workspaceState, key + episode + expiry).
  const messageDismissals = createWorkspaceDismissals(context.workspaceState, { log: deps.log });
  const messageCenter = createMessageCenter({
    now: () => Date.now(),
    dismissals: messageDismissals,
    log: deps.log,
    publish: (frame) => {
      post(frame);
      updateChatBadge();
      // Decision 1: a message the user must act on also reaches them natively when the
      // panel is hidden or that chat is not on screen. The port decides (once per key
      // and episode); everything else waits in the bar.
      if (frame.t === "message/set") {
        deps.nativeMessages?.show(frame.message, {
          panelVisible: panelVisibleNow(),
          chatShowing: (chatId) => coordinator.isDisplayed(chatId) && panelVisibleNow(),
        });
      }
    },
  });
  context.subscriptions.push({
    dispose: clearRetiredChatScopes(deps.registry, (scope) => messageCenter.clearScope(scope)),
  });
  function updateChatBadge(): void {
    surface.view?.setBadge?.(chatBadgeFor(messageCenter));
  }
  /** 4G: command sentences. The panel has no project of its own, so they are app-scoped. */
  const notices = createPanelNoticePort({
    panelOpen: () => panelOpenNow(),
    center: messageCenter,
    ...(deps.nativeMessages === undefined ? {} : { native: deps.nativeMessages }),
    diagnose: (outcome, detail) => logError("command", outcome, detail),
  });
  /** The host status producers' sink and this panel's tab identity (4C). One
   * panel owns one center, so a fixed id keeps the keys stable. */
  const statusSink = hostStatusSink(messageCenter);
  const STATUS_ID = "panel";
  /** The armed Restart lease's headline follows the `restart` frames this panel posts (4D). */
  const cardMessages = createCardObserver({ sink: statusSink, recoveryKindOf: chatId => recoveryKindOf(chatId) });
  context.subscriptions.push({ dispose: () => cardMessages.retire() });
  /** What a `message/action` does here. "Details" reveals the client log channel, where
   * the line carrying the entry's diagnosticRef (`error #N`) is. */
  const messageActionTable: MessageActionTable = {
    details: () => deps.showLog?.(),
    openChat: (message) => {
      const chatId = chatOfMessage(message);
      if (chatId === undefined || deps.registry.get(chatId) === undefined) return;
      focusChat(chatId);
      deps.revealPanel?.();
    },
  };
  /** Monotonic number written into each client-log error line; a message's
   * `diagnosticRef` names it, and "Details" opens the log where it can be found. */
  let diagnosticCounter = 0;
  /** The welcome flow's launcher/consent slots, shared by reference with the welcome handlers. */
  const launch: LaunchState = { pendingEntry: undefined, pendingContinuation: undefined, launcher: undefined };
  /** The recovery flow's armed confirmation, shared by reference with the recovery handlers. */
  const recoveryState: RecoveryState = { pendingNewSessionChatId: undefined, restartRefusalPosted: false };
  /** Host-mirrored composer height — survives WebviewView
   * disposal (the webview's setState does not); the sentinel distinguishes
   * "never set" from "user set it to exactly 120" for the belt-2 adopt. */
  const uiState: PanelUiState = { composerHeight: 120, composerHeightSet: false, revealPending: false };
  /** Renderer popup/panel open state (chat/popup-state signal) — the
   * keybinding context key consumes this. */
  let rendererPopupOpen = false;
  /** The attached surface reported keyboard focus. */
  let chatFocused = false;
  /** Explicit detachment: chatIds whose close THIS panel initiated
   * (doClose / reconnect / agent removal). Their closed events settle
   * nothing — the initiating flow owns the post-close transition — while an
   * external/natural close of the owning chat still mirrors doClose's
   * survivor focus. */
  const panelInitiatedClose = new Set<string>();
  /** Delivery rule: focus + snapshot-replay switching. */
  const viewContext = createViewContext((chatId, text) => deps.chatService.noteDraft(chatId, "panel", text));
  const opRouter = viewContext.router;
  context.subscriptions.push({ dispose: () => viewContext.dispose() });
  /** The child strip diff baseline (see ChildPresentationState), shared by reference with the presentation cluster. */
  const childState: ChildPresentationState = { lastPostedFacts: undefined };
  /** The shared host coordinator owns
   * selection, navigation generation, titles/ordinals, unread, drafts/
   * anchors presence, close confirmations, the §7.4 neighbor rule, and
   * overview snapshot publication. This panel consumes it for the tab
   * strip and delegates its presentation seams through it. */
  const coordinator = createOverviewCoordinator({
    registry: deps.registry,
    facts: deps.facts,
    displayStore: viewContext.displayStore,
    opRouter,
    agentDisplayName: (agentName) =>
      deps.catalog().find((e) => e.name === agentName)?.agentDefinition.displayName ?? agentName,
    panelVisible: () => panelVisibleNow(),
    // Rung 3: persisted historyStore title as a read-only
    // projection input (§5.2 user > session > historical > ordinal).
    ...(deps.history?.isPinned === undefined ? {} : { pinnedOf: deps.history.isPinned }),
    historicalTitleOf: (agentName, cwd, sessionId) =>
      deps.history?.titleOf?.(agentName, cwd, sessionId),
    // Closed-before-activation surfaces as a non-blocking message (4G).
    notify: notices.notify,
    // No live capture port yet — the Chat renderer already mirrors
    // drafts (chat/draft) and viewport anchors (chat/anchor on every
    // outgoing view swap) into the host store, which is the §11.3 fallback;
    // a live-DOM enrichment port plugs in here without further changes.
  });
  // The coordinator owns per-chat presentation records and the single
  // chatService attachment — tie its lifetime to the extension context so
  // a recreated panel retires the previous one (dispose is idempotent).
  context.subscriptions.push({ dispose: () => coordinator.dispose() });
  const { attention, unsubscribe: unsubscribeAttention } = createPanelAttention({
    deps, coordinator, panelVisibleNow, displayedTarget,
    displayTitle: (chatId, agentName) => displayTitle(chatId, agentName),
  });
  context.subscriptions.push({ dispose: () => attention.dispose() });
  context.subscriptions.push({ dispose: unsubscribeAttention });
  /** Confirmed named-chat Restart — reachable while the
   * chat's turn is running or cancelling forever; never waits for the hung
   * prompt; captures chat + generation at request time and revalidates at
   * confirm. Restoration rides aggregate.reconnect's advertised
   * load/resume; a fresh session stays an explicit user choice. */
  const recoveryCtl = createConversationRecovery({
    chatIds: () => deps.registry.all().map((e) => e.chatId),
    observe: (chatId) => observeRecoverableChat(deps.registry.get(chatId)),
    displayTitle: (chatId) => {
      const entry = deps.registry.get(chatId);
      return entry === undefined ? chatId : displayTitle(chatId, entry.agentName);
    },
    restart: async (chatId) => {
      // The guarded service reconnect, as the server's restart port: current agent definition,
      // consent and flush first; an absent or unconsented definition spawns nothing.
      await runRestartPort(chatId, () => deps.chatService.reconnect(chatId), notice => {
        recoveryState.restartRefusalPosted = true;
        post(notice);
      });
    },
    log: deps.log,
  });
  context.subscriptions.push({ dispose: () => recoveryCtl.dispose() });
  /** Grouped per-chat presentation records (the coordinator's single
   * write point — mutations publish overview snapshots). */
  const display = coordinator.display();
  // The SAME conversation-scoped stop guard the browser uses.
  // Native retention policy (attachments/drafts cleared with the chat) is
  // preserved — the guard only decides scope and revalidation.
  const stopGuard = createStopGuard();
  function stopCaptureOf(chatId: string, entry: ChatRegistryEntry): StopCapture {
    const text = display.draftOf(chatId);
    return captureChatStop(chatId, entry.chat, text === "" ? { kind: "absent" } : { kind: "present", text });
  }
  // Attachment drafts ride the SAME per-chat display record
  // as the text draft — keyed by chatId, never a singleton.

  // Last send's per-attachment fallback notices (out-of-cwd,
  // not-inlined, oversize) — cleared when a new send starts.
  const attachmentNotices = new Map<string, { id: string; name: string; text: string }[]>();
  /** Attachment notice ledger: picker rejections accumulate in the bar and an
   * accepted pick/send retires the raised keys, as the strip did (4F). */
  const attachmentLedger = createAttachmentNoticeLedger({
    clearKeys: (keys) => { for (const key of keys) messageCenter.clear(key); },
  });

  /** The only view-mutation path — a discriminated transition. Stale
   * epochs are dropped by the model; an old epoch never selects a new flow. */
  function applyFlow(transition: FlowTransition, expectEpoch?: number): boolean {
    const out = applyFlowTransition(
      flow,
      transition,
      expectEpoch !== undefined ? { expectEpoch } : undefined,
    );
    if (out.status === "applied") {
      flow = out.state;
      const visible = visibleViewOf(flow.flow);
      if (visible.view === "show-child" && flow.flow.t === "show-child") {
        viewContext.select({ kind: "chat", chatId: visible.chatId, childId: flow.flow.childId });
      } else if (visible.view === "show-chat") {
        viewContext.select({ kind: "chat", chatId: visible.chatId });
      }
    }
    // A view transition changes the strict display predicate —
    // hidden attention may become notify-worthy (and vice versa).
    if (out.status === "applied") attention?.evaluate();
    return out.status === "applied";
  }

  /** The validator-facing view/chatId pair of the current flow. */
  function ui(): { view: PanelViewName; chatId: string } {
    return visibleViewOf(flow.flow);
  }

  /** The one view-target predicate shared by the host snapshot
   * and the attention observation — the displayed child id iff the flow
   * shows that child's view, otherwise the root view; undefined when no
   * chat surface is displayed at all. */
  function displayedTarget():
    | { chatId: string; childId: string; kind: "child" }
    | { chatId: string; kind: "root" }
    | undefined {
    const current = ui();
    if (flow.flow.t === "show-child" && current.view === "show-child") {
      return { chatId: current.chatId, childId: flow.flow.childId, kind: "child" as const };
    }
    if (current.view === "show-chat") return { chatId: current.chatId, kind: "root" as const };
    return undefined;
  }

  /** The owner scope an answer intent addresses. The intent validator admits an answer only for a
   * card of the displayed scope (the child's cards in the child view, the root's otherwise), so
   * the displayed child, if any, is the owner. */
  function answerOwner(): { childId: string | undefined } {
    const target = displayedTarget();
    return { childId: target?.kind === "child" ? target.childId : undefined };
  }

  function focusedEntry(): ChatRegistryEntry | undefined {
    const selection = viewContext.selection();
    return selection.kind === "chat" ? deps.registry.get(selection.chatId) : undefined;
  }
  function focusedChatId(): string {
    const selection = viewContext.selection();
    return selection.kind === "chat" ? selection.chatId : "";
  }
  function liveCwd(): string {
    return focusedEntry()?.cwd ?? "";
  }
  function liveChat(): ChatAggregate | undefined {
    return focusedEntry()?.chat;
  }
  /** The strict displayed-child predicate — the root view
   * never satisfies a child target and vice versa. */
  function isDisplayedChild(chatId: string, childId: string): boolean {
    return (
      visibleViewOf(flow.flow).view === "show-child" &&
      flow.flow.t === "show-child" &&
      flow.flow.chatId === chatId &&
      flow.flow.childId === childId
    );
  }
  /** Facts value compare: childFactsOf is the single construction site, so
   * its fixed key order makes a serialized compare a faithful diff. */
  function childFactsEqual(a: ChildFactsView, b: ChildFactsView): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  /** The frames `carriesDisplayDefaults` selects leave here stamped with the
   * resolved starting modes (the one place the panel adds them; the browser
   * shell stamps the same frames with the same predicate). Absent
   * `deps.displayDefaults` = frames go unstamped. */
  function withDisplayDefaults(message: HostMessage): HostMessage {
    if (!deps.displayDefaults || !carriesDisplayDefaults(message)) return message;
    return { ...message, displayDefaults: deps.displayDefaults() };
  }

  function post(frame: HostMessage): void {
    const message = withDisplayDefaults(frame);
    // Leaving the chat view destroys any open popup — a stale
    // context key must not permanently block Escape cancellation.
    if (message.t === "view" && message.view !== "show-chat") {
      setPopupKey(false);
      updateLoadOverlayKey();
    }
    viewState.track(message);
    cardMessages.observe(message);
    void surface.view?.webview.postMessage(message);
  }

  function setPopupKey(on: boolean): void {
    if (rendererPopupOpen === on) return;
    rendererPopupOpen = on;
    deps.setPopupOpen?.(on);
  }

  function setFocusKey(on: boolean): void {
    if (chatFocused === on) return;
    chatFocused = on;
    deps.setChatFocused?.(on);
  }

  /** Schaltpult.loadOverlay — set while the FOCUSED chat's overlay is up so
   * the schaltpult.cancelCurrentTurn keybinding yields Escape to the load. */
  function updateLoadOverlayKey(): void {
    deps.setLoadOverlay?.(
      visibleViewOf(flow.flow).view === "show-chat" &&
        display.isLoading(focusedChatId()),
    );
  }

  function setLoadOverlayState(chatId: string, up: boolean, label?: string): void {
    display.setLoading(chatId, up, label);
    updateLoadOverlayKey();
    post({ t: "load/overlay", chatId, up, label: display.loadLabelOf(chatId) });
  }

  /** Coarse "the panel is visible" hint for the attention/publication paths. */
  function panelVisibleNow(): boolean {
    if (deps.panelVisible !== undefined) return deps.panelVisible();
    return surface.view === undefined ? true : surface.viewVisibleHint;
  }

  /** The panel is OPEN: a webview exists and is visible, so the bar can show a
   * command sentence now. (Without a webview nothing would post; `visible` vetoes
   * a view the host already reports as hidden.) */
  function panelOpenNow(): boolean {
    if (deps.panelVisible !== undefined) return deps.panelVisible();
    return surface.view !== undefined && surface.viewVisibleHint && surface.view.visible !== false;
  }

  function showWelcome(): void {
    applyFlow({ t: "welcome" });
    refreshWelcome();
  }

  /** The ONE New-conversation launcher behavior behind the palette
   * command, the overview view-title action, and the card menu. Cancelling
   * before registration creates no card — a card appears only when
   * chatRegistered fires. */
  function openLauncher(fromChatId?: string): void {
    const prefill = coordinator.launcherPrefill(fromChatId);
    launch.launcher = {
      agentName: prefill?.agentName ?? null,
      cwdDir: prefill?.cwdDir ?? null,
      returnChatId: coordinator.currentChatId() ?? null,
    };
    showWelcome();
  }

  function refreshWelcome(): void {
    post({
      t: "view",
      view: "welcome",
      catalog: catalogSnapshot(),
      recentAgent:
        deps.recentAgent?.(liveCwd() !== "" ? liveCwd() : undefined) ?? null,
      // The unified launcher rides the welcome view with its prefill.
      ...(launch.launcher !== undefined ? { prefill: launch.launcher } : {}),
    });
    const pendingClose = coordinator.pendingCloseChatId();
    if (pendingClose !== undefined) {
      post({ t: "close/confirm", chatId: pendingClose });
    }
    const removeCard = mgmt.pendingRemovalCard();
    if (removeCard !== undefined) {
      post({
        t: "remove/confirm-card",
        agentName: removeCard.agentName,
        liveChats: removeCard.liveChats,
      });
    }
  }

  function catalogSnapshot() {
    return projectCatalog(deps.catalog());
  }

  const { mgmt, showAddForm } = createPanelAgentManagement({
    deps, coordinator, display, opRouter, panelInitiatedClose, notices,
    getFlow: () => flow,
    panelVisible: () => deps.panelVisible?.() ?? surface.view?.visible === true,
    applyFlow, post, ui, focusedChatId, focusChat, showWelcome, refreshWelcome,
  });

  const { beginChat, requestReconnectConsent, startChat, openExistingSession, presentOpenSessionOutcome } =
    createPanelChatStart({
      deps, launch, coordinator, notices,
      getFlow: () => flow,
      applyFlow, post, ui, focusedChatId, showWelcome,
    });

  // The coordinator is the SINGLE chatService presentation
  // attachment (§11.5 event seam); this panel installs the webview-side
  // presentation. Selection/unread/publication decisions live in the
  // coordinator — the callbacks below only post to the webview.
  coordinator.setView({
    activate: (target) => {
      if (target.t === "chat") presentChat(target.chatId);
      else presentChild(target.chatId, target.childId);
    },
    delivered: () => {},
    onStateChange: (chatId: string, state: { lifecycle: LifecycleState; turn: TurnState; binding?: SessionBinding; turnIdentity?: TurnIdentity }) =>
      onChatState(chatId, state),
    onSessionInfo: (chatId: string) => onSessionMeta(chatId),
    // Pending permission/elicitation cards are host state — the
    // focused chat gets a full card push; unread flagging is the
    // coordinator's (unfocused chats). The child view pushes its own
    // child-filtered set — the change fires on the OWNING ROOT chatId.
    onInteractionsChange: (chatId: string) => {
      const pending = deps.registry.get(chatId)?.chat.pendingInteractions() ?? [];
      viewContext.retainPartialForms(chatId, pending.filter((i) => i.kind === "elicitation" && i.mode === "form").map((i) => ({ chatId, childId: i.child?.childId, interactionId: i.interactionId })));
      repostFocusedInteractions(chatId);
    },
    // Queue projection push mirrors the interactions sink
    // (focused chat only — presentChat replays it for every switch).
    onQueuedChange: (chatId: string) => {
      if (chatId === focusedChatId() && visibleViewOf(flow.flow).view === "show-chat") postQueuedPrompts(chatId);
    },
    onQueuedDeliveryFailure: (chatId, failure) => {
      // The queued send already consumed the draft and cleared the
      // chips. Restore both so the user can shrink an attachment and retry.
      const { text: draft, attachments } = restoreSubmission(failure, {
        text: display.draftOf(chatId),
        attachments: display.attachmentsOf(chatId),
      });
      display.setAttachments(chatId, attachments);
      display.setDraft(chatId, draft);
      postAttachments(chatId);
      post({ t: "prompt-error", chatId, reason: failure.reason, draft });
    },
    // A live child update patches the displayed child's
    // strip through `child-facts`; only explicit bulk transitions re-present
    // view + snapshot. A timeline-only frame posts nothing.
    onSubagentsChange: (change) => {
      if (!isDisplayedChild(change.rootChatId, change.childId)) return;
      if (change.bulk === true) {
        presentChild(change.rootChatId, change.childId);
        return;
      }
      const strip = childFactsOf(change.rootChatId, change.childId);
      if (strip === undefined) return;
      const retained = childState.lastPostedFacts;
      const sameTarget =
        retained !== undefined &&
        retained.chatId === change.rootChatId &&
        retained.childId === change.childId;
      // Entering/leaving `unavailable` replaces the timeline region itself —
      // a structural re-present, never a strip patch.
      if (!sameTarget || retained.unavailable !== strip.unavailable) {
        presentChild(change.rootChatId, change.childId);
        return;
      }
      if (childFactsEqual(retained.facts, strip.facts)) return;
      childState.lastPostedFacts = {
        chatId: change.rootChatId,
        childId: change.childId,
        facts: strip.facts,
        unavailable: strip.unavailable,
      };
      post({
        t: "child-facts",
        chatId: change.rootChatId,
        childId: change.childId,
        ...strip.facts,
      });
    },
    // A child timeline op is delivered only into the
    // currently displayed child transcript — the displayed-child predicate
    // mirrors onSubagentsChange, and the gate mirrors the root `delivered`.
    // Health publication only — never unread, never selection.
    onTurnHealth: (chatId: string) => {
      if (chatId === focusedChatId() && visibleViewOf(flow.flow).view === "show-chat") postTurnHealth(chatId);
    },
    onHealthDismissal: (chatId: string) => {
      if (chatId === focusedChatId() && visibleViewOf(flow.flow).view === "show-chat") postTurnHealth(chatId);
    },
    // A pre-session pick failed at send time — the same
    // field-scoped message and rollback frame as chat/option-select (never a
    // modal, never a timeline row).
    onOptionError: (chatId: string, configId: string, reason: string) => {
      const entry = deps.registry.get(chatId);
      const name = optionNameFor(entry?.chat.sessionOptions(), configId);
      messageCenter.clear(optionFailureKey(chatId));
      raiseFieldFailure(messageCenter, optionFailure(chatId, configId, name, reason));
      post({ t: "option-error", chatId, optionName: name, reason });
    },
    loadOverlay: (chatId: string, up: boolean, label?: string) =>
      setLoadOverlayState(chatId, up, label),
    // Unread rides the coordinator's overview snapshot
    // publication — there is no strip to push.
    // §7.1 same-card reveal: skip the replay when this chat is already the
    // displayed view (activation must not rebuild the transcript).
    // Strict predicate: no attached Chat document is not display —
    // a disposed/never-resolved webview must not count as visible delivery.
    isDisplayed: (chatId, childId) =>
      surface.view !== undefined &&
      (childId !== undefined
        ? // Strict child-display predicate — the root view never
          // satisfies a child target and vice versa (full-target compare).
          ui().view === "show-child" &&
          ui().chatId === chatId &&
          flow.flow.t === "show-child" &&
          flow.flow.childId === childId
        : ui().view === "show-chat" && ui().chatId === chatId),
  });

  const operationDelivery = createSnapshotDelivery<Extract<import("../application/projectFacts.js").ProjectFactEvent, { type: "aggregate"; seam: "emit" | "onChildOp" }>>((event) => {
    if (event.seam === "emit") {
      const [env] = event.args;
      if (surface.view !== undefined && panelVisibleNow() && ui().view === "show-chat" && ui().chatId === env.chatId && opRouter.deliver(env)) {
        // The first agent row of a turn proves it is under way; the receipt
        // line yields to it (4C), as the browser's own clear did.
        if (provesTurnUnderWay(env.op, (deps.registry.get(env.chatId)?.chat.state().turn.phase ?? "idle") !== "idle")) {
          statusSink.clear(deliveryStatusKey(STATUS_ID, env.chatId));
        }
        post({ t: "op", chatId: env.chatId, rev: env.rev, op: env.op });
      }
    } else {
      const [env] = event.args;
      if (isDisplayedChild(env.rootChatId, env.childId) && opRouter.deliverChild({ chatId: env.rootChatId, childId: env.childId, rev: env.rev })) {
        post({ t: "op", chatId: env.rootChatId, rev: env.rev, op: env.op, childId: env.childId });
      }
    }
  });
  context.subscriptions.push({ dispose: subscribeChatOperations(deps.facts, (event) => operationDelivery.deliver(event)) });

  const presenter = createChatViewPresenter();

  /** Switch (coordinator-delegated): the coordinator validates
   * membership, bumps the navigation generation, and focuses the registry
   * entry; presentChat performs the view presentation. Zero ACP RPCs. */
  function focusChat(chatId: string, origin: ActivationOrigin = "panel"): void {
    coordinator.activate(chatId, origin);
  }

  const presentation = createPanelPresentation({
    deps, childState, messageCenter, presenter, operationDelivery, launch, display, coordinator, opRouter,
    recoveryState, panelInitiatedClose, recoveryCtl, attachmentNotices, statusSink, viewContext, mgmt,
    get attention() { return attention; },
    get flow() { return flow; },
    get composerHeight() { return uiState.composerHeight; },
    focusedChatId, applyFlow, post, updateLoadOverlayKey, focusChat, showWelcome,
    ui, displayedTarget, refreshWelcome,
  });
  const {
    presentChat, presentChild, childFactsOf, onChatState, postSessionMeta,
    postAttachments, recoveryKindOf, postRestart, postTurnHealth, postRecovery, displayTitle,
    optionsOf, commandsOf, favoritesOf, postDisplayDefaults, postBusySendModeChanged, hostState,
    postQueuedPrompts, repostFocusedInteractions, handleAuthFlowChange,
  } = presentation;

  const { closeChat, confirmStopAndClose, cancelCloseDecision, dismissReplacement } = createPanelClose({
    deps, stopGuard, coordinator, recoveryState, display, opRouter, statusSink, STATUS_ID,
    viewState, panelInitiatedClose,
    get flow() { return flow; },
    get composerHeight() { return uiState.composerHeight; },
    stopCaptureOf, ui, focusedChatId, applyFlow, post, displayTitle, commandsOf, optionsOf, favoritesOf,
    clearAttachmentMessages: (chatId, kind) => attachmentLedger.clear(chatId, kind), logError, refreshWelcome, focusChat, showWelcome,
  });

  const surfaceController = createPanelSurface({
    context, deps, surface, uiState, viewState, messageCenter, viewContext, attention,
    panelViewId: PANEL_VIEW_ID,
    get flow() { return flow; },
    setFocusKey, setPopupKey, updateLoadOverlayKey, post, ui, focusedChatId, focusChat, presentChild,
    isDisplayedChild, handleIntent,
  });
  const { replayCurrentView, location: chatLocation, clearWebviewState } = surfaceController;

  /** A usage/session-title update crossed the aggregate boundary —
   * refresh the strip label everywhere and, for the focused chat, the banner +
   * footer. The same values ride the show-chat tail, so reloads restore free. */
  function onSessionMeta(chatId: string): void {
    // Metadata/activity recording is a service application effect
    // (chatService.onSessionInfo) — this seam is presentation-only now.
    if (chatId !== focusedChatId()) return;
    postSessionMeta(chatId);
  }

  /** The ONE rename write — overview, header, switcher, history. */
  function renameChat(chatId: string, title: string): void {
    deps.chatService.renameChat(chatId, title, display);
  }

  // --- Inbound intent handling (allow-list + host-state id checks). ---

  const toolGlue = createPanelToolGlue({ deps, post, displayedTarget });

  const welcomeCtx: WelcomeHandlerCtx = {
    deps, launch, mgmt, post, beginChat, startChat, reopenSession: openExistingSession,
    refreshWelcome, showWelcome, focusChat, applyFlow, ui, showAddForm,
  };
  const composerCtx: ComposerHandlerCtx = {
    deps, display, statusSink, STATUS_ID, attachmentNotices, attachmentLedger, post, postAttachments,
    postQueuedPrompts, recoveryKindOf, titleOf: displayTitle,
  };
  /** Arms the restart confirmation lease under current launch authority (the shared pre-check,
   * as on the server): a refusal shows one error and arms nothing. The confirm-time reconnect
   * stays authoritative. One path for the recovery intent and the overview card. */
  const armRestart: RecoveryHandlerCtx["armRestart"] = (chatId, source) => armRestartGuarded(
    chatId,
    deps.registry.get(chatId),
    { catalog: deps.catalog(), consent: deps.consent },
    {
      postRefusal: refusal => {
        deps.log.warn(`panel: ${source} refused (${refusal.reason})`);
        post(restartRefusedNotice(refusal, chatId));
      },
      requestRestart: target => recoveryCtl.requestRestart(target),
    },
  );
  const recoveryCtx: RecoveryHandlerCtx = {
    deps, display, recoveryCtl, armRestart, recovery: recoveryState, post, postRecovery, postRestart, setLoadOverlayState,
    focusChat, completeActivation: chatId => coordinator.completeActivation(chatId), beginChat, ui, focusedChatId,
  };

  const chatCtx: ChatHandlerCtx = {
    deps, display, messageCenter, opRouter,
    answerOwner, closeChat, confirmStopAndClose, cancelCloseDecision, dismissReplacement, focusChat,
    focusedChatId, liveChat, post, postTurnHealth, repostFocusedInteractions,
    requestReconnectConsent,
    setPopupKey,
    completeActivation: chatId => coordinator.completeActivation(chatId),
    titleOf: (chatId, agentName) => coordinator.titleOf(chatId, agentName),
  };
  const toolCtx: ToolHandlerCtx = { deps, ...toolGlue, displayedTarget };
  const childCtx: ChildHandlerCtx = { deps, coordinator, post };
  const uiCtx: UiHandlerCtx = { deps, display, mgmt, uiState, postDisplayDefaults };
  const messageCtx: MessageHandlerCtx = { deps, messageCenter, messageActionTable };
  const webviewCtx: WebviewHandlerCtx = {
    uiState, post, replayCurrentView,
    get flow() { return flow; },
  };

  const INTENT_HANDLERS = {
      ...createChatHandlers(chatCtx),
      ...createToolHandlers(toolCtx),
      ...createChildHandlers(childCtx),
      ...createUiHandlers(uiCtx),
      ...createMessageHandlers(messageCtx),
      ...createWebviewHandlers(webviewCtx),
      ...createWelcomeHandlers(welcomeCtx),
      ...createComposerHandlers(composerCtx),
      ...createRecoveryHandlers(recoveryCtx),
  } satisfies { [K in IntentCommand]: IntentHandler<K> };

  const INTENT_HANDLER_MAP: ReadonlyMap<string, (intent: PanelIntent) => unknown> =
    new Map(Object.entries(INTENT_HANDLERS) as [string, (intent: PanelIntent) => unknown][]);

  async function handleIntent(raw: Record<string, unknown>): Promise<void> {
    // 3B: the dispatcher boundary. A handler may return a Result/Failure (raised through
    // the center); a throw or rejection becomes internal.unexpected plus a client-log
    // line carrying the diagnosticRef. Handlers that return nothing are unchanged.
    let accepted: PanelIntent | undefined;
    await runBoundary(async () => {
      // Validate identity/view synchronously, before any mutation or await.
      const verdict = validatePanelIntent(raw, hostState());
      if (!verdict.accepted) {
        logRefusedCommand(deps.log, "panel: rejected webview intent", raw, verdict.reason, deps.registry.closedRecently);
        return undefined;
      }
      const intent = verdict.intent;
      accepted = intent;
      const trace = describeUiCommand(intent);
      if (trace !== undefined) deps.log.debug(trace);
      const handler = INTENT_HANDLER_MAP.get(intent.command);
      if (handler === undefined) return assertUnhandled(intent as never); // compiler-bypass sink
      return handler(intent);
    }, intentBoundarySink(() => accepted, String(raw.command)));
  }

  /** The scope an intent's failure is raised under: its chat, else the app. A command
   * that failed before it was validated names no chat (the client's claim is not trusted). */
  function scopeOfIntent(intent: PanelIntent | undefined): MessageScope {
    const named = fieldsOf(intent);
    if (typeof named.chatId !== "string") return { kind: "app" };
    return typeof named.childId === "string"
      ? { kind: "chat", chatId: named.chatId, childId: named.childId }
      : { kind: "chat", chatId: named.chatId };
  }

  /** One numbered error line in the client log; returns the number (the diagnosticRef). */
  function logError(command: string, what: string, text: string): number {
    const ref = ++diagnosticCounter;
    deps.log.error(`panel: error #${ref} (${command}) ${what}: ${text}`);
    return ref;
  }

  function intentBoundarySink(intentOf: () => PanelIntent | undefined, command: string): BoundarySink {
    return {
      failure(failure: Failure): void {
        const technical = failureDiagnosticText(failure);
        const diagnosticRef = technical.length > 0 ? logError(command, failure.code, technical) : undefined;
        raiseFailure(messageCenter, failure, scopeOfIntent(intentOf()), diagnosticRef === undefined ? {} : { diagnosticRef });
      },
      unexpected(error: unknown): void {
        const diagnosticRef = logError(command, "unexpected", errorSummary(error));
        raiseUnexpected(messageCenter, scopeOfIntent(intentOf()), { diagnosticRef });
      },
    };
  }

  // Registry changes reshape the welcome view (no strip).
  const unsubscribeWelcome = deps.registry.onChatsChange(() => {
    if (ui().view === "welcome") refreshWelcome();
  });
  context.subscriptions.push({ dispose: unsubscribeWelcome });

  const { commands } = createPanelCommands({
    deps, coordinator, notices, messageCenter, optionsOf, post, focusChat, closeChat, showWelcome, openLauncher,
  });

  const overview: PanelHandle["overview"] = {
    subscribe: (callback) => coordinator.subscribe(callback),
    snapshot: () => coordinator.snapshot(),
    openChatIds: () => deps.registry.all().map((e) => e.chatId),
    restartOfferedChatIds: () =>
      deps.registry.all().map((e) => e.chatId).filter((id) => recoveryCtl.restartOffered(id)),
    childIdsByChat: () => coordinator.childIdsByChat(),
    activateChild: (chatId, childId) => coordinator.activateChild(chatId, childId),
    toggleExpand: (chatId, childId) => coordinator.toggleExpand(chatId, childId),
    toggleIdleGroup: (chatId, groupId) => coordinator.toggleIdleGroup(chatId, groupId),
    cancelChildWork: (chatId, childId) => coordinator.cancelChildWork(chatId, childId),
  };
  const overviewActions: PanelHandle["overviewActions"] = {
    start: (fromChatId?: string) => openLauncher(fromChatId),
    find: () => commands.switchChat(),
    nextInput: () => {
      // Zero targets → visible no-op message (the command title is
      // disabled via the schaltpult.overviewNextInput context key belt).
      if (coordinator.nextInput() === false) {
        notices.notify("overview.none-need-input");
      }
    },
    rename: (chatId: string, title: string) => renameChat(chatId, title),
    markUnread: (chatId: string) => { if (deps.registry.get(chatId) !== undefined) display.flagUnread(chatId, null); },
    pin: (chatId: string, pinned: boolean) => { if (deps.chatService.pinChat(chatId, pinned)) coordinator.refresh(); },
    cancelTurn: (chatId: string) => {
      void coordinator.cancelTurn(chatId);
    },
    restartRequest: (chatId: string) => {
      // The shared authority revalidates eligibility itself; arming
      // is refused for idle/unknown chats with zero effects.
      if (!armRestart(chatId, "overview/restart-request")) return;
      recoveryState.restartRefusalPosted = false;
      // Deliberate user action: reveal the named confirmation surface in
      // Chat (synchronous coordinator activation; the lease's captured
      // generation is revalidated again at confirm).
      focusChat(chatId, "overview");
      postRestart(chatId);
    },
    closeRequest: (chatId: string) => {
      void closeChat(chatId); // the SAME guard as the palette stop
    },
    closeConfirm: (chatId: string) => {
      if (coordinator.pendingCloseChatId() === chatId) void confirmStopAndClose(chatId);
    },
    closeCancel: (chatId: string) => cancelCloseDecision(chatId),
  };
  const overviewPort: PanelHandle["overviewPort"] = {
    subscribe: overview.subscribe,
    snapshot: overview.snapshot,
    openChatIds: overview.openChatIds,
    restartOfferedChatIds: overview.restartOfferedChatIds,
    childIdsByChat: overview.childIdsByChat,
    childIntents: {
      select: (chatId, childId) => { overview.activateChild(chatId, childId); },
      toggleExpand: overview.toggleExpand,
      toggleIdleGroup: overview.toggleIdleGroup,
      cancel: overview.cancelChildWork,
    },
    actions: {
      start: overviewActions.start,
      find: () => { void overviewActions.find(); },
      nextInput: overviewActions.nextInput,
      rename: overviewActions.rename,
      pin: overviewActions.pin,
      markUnread: overviewActions.markUnread,
      cancelTurn: overviewActions.cancelTurn,
      restartRequest: overviewActions.restartRequest,
      closeRequest: overviewActions.closeRequest,
      closeConfirm: overviewActions.closeConfirm,
      closeCancel: overviewActions.closeCancel,
    },
  };

  return {
    messages: messageCenter,
    runMessageAction: (key, actionId) => dispatchMessageAction(messageCenter, key, actionId, messageActionTable),
    notify: notices.notify,
    reportFailure: (failure) => notices.reportFailure(failure),
    diagnoseMessage: (outcome, detail) => logError("chat", outcome, detail),
    flushMessageDismissals: () => messageDismissals.flush(),
    latchMessageDismissals: () => messageDismissals.latch(),
    location: chatLocation,
    clearWebviewState,
    overview,
    onAuthFlowChange: handleAuthFlowChange,
    activateChat: (chatId: string, origin: ActivationOrigin) => {
      focusChat(chatId, origin);
    },
    isDisplayed: (chatId: string) => coordinator.isDisplayed(chatId),
    setMessage: (chatId: string, text: string) => {
      if (deps.registry.get(chatId) === undefined) return false;
      display.setDraft(chatId, text);
      if (focusedChatId() === chatId) post({ t: "draft-recovered", chatId, text, source: "recovery" });
      return true;
    },
    chatDirectory: () => focusedEntry()?.cwd,
    addToMessage: (part: string) => {
      const entry = focusedEntry();
      if (entry === undefined) {
        notices.notify("chats.none-open");
        return false;
      }
      const text = withPart(display.draftOf(entry.chatId) ?? "", part);
      if (text.length > MESSAGE_CAP) {
        notices.notify("chat.message-full");
        return false;
      }
      display.setDraft(entry.chatId, text);
      post({ t: "draft-recovered", chatId: entry.chatId, text, source: "recovery" });
      return true;
    },
    requestConsent: (agentName: string) => {
      const entry = deps.catalog().find((e) => e.name === agentName);
      if (entry === undefined) return;
      void beginChat(entry);
    },
    openExistingSession,
    presentOpenSessionOutcome,
    onDisplayDefaultsChanged: postDisplayDefaults,
    onBusySendModeChanged: postBusySendModeChanged,
    onAgentsConfigChanged() {
      // Idempotent full-snapshot push; welcome also re-tracks its view
      // message so a later webview reload replays the fresh catalog.
      // The replacement/catalog overlay is owned by the select-agent
      // flow — its dismiss intent is rejected in every other view
      // (validatePanelIntent), so pushing it elsewhere would strand an
      // undismissible overlay. Other views pick the fresh catalog up lazily
      // on their next beginChat/catalogSnapshot() read.
      if (ui().view === "select-agent") {
        post({
          t: "replacement/catalog",
          // matches the owning id the overlay was opened with (chat/new
          // setUi("select-agent", intent.chatId)); the module-level
          // liveChatId is "" when the overlay came from the consent view.
          liveChatId: ui().chatId,
          catalog: catalogSnapshot(),
        });
      }
      if (ui().view === "welcome") refreshWelcome();
      // A hidden-options edit reaches an open chat without reconnecting:
      // re-push the focused chat's options frame from the fresh catalog.
      const chatId = focusedChatId();
      if (chatId !== "" && visibleViewOf(flow.flow).view === "show-chat") postSessionMeta(chatId);
    },
    showAddForm,
    editAgent: (name: string) => mgmt.editAgent(name),
    requestRemoveAgent: async (name: string) => {
      await mgmt.requestRemoveAgent(name);
    },
    commands,
    overviewActions,
    overviewPort,
  };
}
