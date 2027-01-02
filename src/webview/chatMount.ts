import { commandOf } from "../wire/clientCommands.js";
import type { ClientCommand, EmitCommand } from "../wire/clientCommands.js";
import { createChatMemory, type ChatMemory } from "../presentation/chatMemory.js";
import type { HostMessage } from "../wire/protocol.js";
import { openSavedPrompts, openUncommitted, handleChatKey } from "./chatActions.js";
import {
  applyAttachments,
  applyAttachmentsUnavailable,
  applyInteractions,
  applyLoadOverlay,
  applyOptionError,
  applyQueuedPrompts,
  applyRecovery,
  applyRestart,
  applySessionMeta,
  applyTurn,
  headerPatchOf,
  applyTurnHealth,
  applyUrlOpenResult,
  activeRecoveryCard,
  clearPendingPicks,
  dropForeignRecovery,
  frameInScope,
} from "../client/chatModel.js";
import type { InteractionCapabilities } from "./capabilities.js";
import { tagScrollableRegions } from "./cardParts.js";
import { buildSettledElicitationCard, buildSettledPermissionCard } from "./settledCards.js";
import {
  COMPOSER_DEFAULT_PX,
  COMPOSER_MAX_PX,
  COMPOSER_MIN_PX,
  type ComposerState,
} from "./composer.js";
import { createChildStrip } from "./childStrip.js";
import { ViewPreferences } from "./viewPreferences.js";
import { ChatVisibility } from "./chatVisibility.js";
import { PendingCapturedBodies } from "../client/capturedPending.js";
import { h } from "./dom.js";
import { createAuthCard } from "./authCard.js";
import { createChildShell } from "./childShell.js";
import { createChatShell } from "./chatShell.js";
import { createSetupViews } from "./setupViews.js";
import { createRecoveryCards } from "./recoveryCards.js";
import { createChatViewState } from "./chatViewState.js";
import { createChatMessageRecords } from "./chatMessageRecords.js";
import { createChatOptionsController } from "./chatOptionsController.js";
import { createChatCards } from "./chatCards.js";
import { createChatHeader } from "./chatHeader.js";
import { createChatReadingPosition } from "./chatReadingPosition.js";
import { createBackToLastSeen } from "../presentation/backToLastSeen.js";
import { disposeAnchorReporter, tearDownChatView } from "./chatSurface.js";
import { El } from "./chatElements.js";
import { cssEscape } from "./cssEscape.js";
import type { MessageBarHandle } from "./messageView.js";
import type { FieldRef } from "../messages/model.js";
import { noticeMessage } from "../messages/noticeFrames.js";
import { messageText } from "../messages/catalog.js";
import { MAX_DRAFT_TEXT_LENGTH } from "../domain/wireLimits.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";

// --- Wire shapes: type-imported from the browser-safe protocol;
// local aliases below keep the historical names. ---

/** The shell-owned recovered-draft frame (no host round-trip). */
export const DRAFT_RECOVERED = "draft-recovered";


// --- Meta wire shapes (mirror of panelContract/connection) ---

// SlashCommandLite lives in presentation/slashCommands.ts (one home).
// The panel view model lives in presentation/sessionOptions.ts (one home).

export interface ChatBridge {
  post(message: ClientCommand): void;
  subscribe(listener: (message: unknown) => void): () => void;
  ready(): void;
  getState?(): unknown;
  setState?(state: unknown): void;
}

// --- Host-message dispatch tags (8G1) ---------------------------------------
//
// `update` owns 38 of the 65 HostMessage tags; the other 27 belong to the
// browser shell and are tolerated by doing nothing. The tuples are exported
// for the runtime partition test; the guards below make tsc reject a missing,
// removed or doubly-classified tag.

export const CHAT_MOUNT_TAGS = [
  "view",
  "session-meta",
  "display-defaults",
  "model-favorites",
  "load/overlay",
  "snapshot",
  "unseen",
  "reveal",
  "child-facts",
  "child-recovery",
  "op",
  "turn",
  "background",
  "prompt-error",
  "chat-attachments",
  "queued-prompts",
  "queued-prompt-text",
  "chat-prompts",
  "saved-prompts",
  "continue-options",
  "chat-files",
  "submission-state",
  "attachments-unavailable",
  DRAFT_RECOVERED,
  "close/confirm",
  "auth",
  "recovery",
  "restart",
  "turn-health",
  "interactions",
  "url-open-result",
  "open-location-result",
  "captured/copy-outcome",
  "captured/answer",
  "captured/copy-text",
  "captured/refused",
  "option-error",
  "notice",
  "remove/confirm-card",
  "message/set",
  "message/clear",
  "messages",
] as const;

export const IGNORED_HOST_TAGS = [
  "agents/browse-refused",
  "agents/browsing",
  "agents/opened",
  "app/reset-done",
  "app/reset-refused",
  "attachment-refused",
  "agents",
  "failed-work",
  "failed-work-outcome",
  "files/content",
  "files/listing",
  "files/open",
  "files/refused",
  "overview",
  "projects/feed",
  "permission-rules",
  "receipt",
  "receipt-absent",
  "receipt-restored",
  "receipt-restore-refused",
  "receipts",
  "resync-failed",
  "stop/ended",
  "stop/stopped",
  "submission-refused",
  "tab/cloned",
  "tab/clone-expired",
  "tab/clone-refused",
  "tab/clone-result",
  "tab/clone-ticket",
  "tab/ended",
  "tab/restore",
  "tab/resume",
  "tab/superseded",
] as const;

type ChatMountTag = (typeof CHAT_MOUNT_TAGS)[number];
type IgnoredHostTag = (typeof IGNORED_HOST_TAGS)[number];

type UpdateHandler<K extends ChatMountTag> = (msg: Extract<HostMessage, { t: K }>) => void;

// Compile-time guards: every HostMessage tag is classified exactly once.
const everyHostTagClassified:
  Exclude<HostMessage["t"], ChatMountTag | IgnoredHostTag> extends never ? true : never = true;
const noUnknownTag:
  Exclude<ChatMountTag | IgnoredHostTag, HostMessage["t"]> extends never ? true : never = true;
const noOverlap:
  Extract<ChatMountTag, IgnoredHostTag> extends never ? true : never = true;
void everyHostTagClassified;
void noUnknownTag;
void noOverlap;

export function mountChatView({ root, bridge, capabilities = {}, memory = createChatMemory(), pendingBodies: injectedPendingBodies, messages: injectedMessages, now }: { root: HTMLElement; bridge: ChatBridge; capabilities?: InteractionCapabilities; /** Outlives this mount where the shell mounts one per chat. */ memory?: ChatMemory; /** Observation seam for the lifecycle rows; every production call site passes none. */ pendingBodies?: PendingCapturedBodies; /** The surface's message bar, when the shell owns one. Absent: the mount creates its own as the last child of `root` (the VS Code panel). */ messages?: MessageBarHandle; /** Wall clock; production uses Date.now. */ now?: () => number }): { update(message: unknown): void; refreshMarkers(): void; openSavedPrompts(): void; openUncommitted(path?: string): void; goToRow(rowId: string, terminalId?: string): boolean; flushAnchor(): void; retire(): void; setConnectionLive(live: boolean): void; dispose(): void } {
  let disposed = false;
  let connectionLive = true;
  const viewState = createChatViewState();
  const lastSeen = createBackToLastSeen();
  let shownRootChat: string | undefined;
  root.classList.add("chat-mount");
  /** Bounded per-mount pending store, pruned on every terminal
   * outcome, every view render and disposal. */
  const pendingBodies = injectedPendingBodies ?? new PendingCapturedBodies();
  const vscode = { postMessage: (message: ClientCommand) => { if (!disposed) bridge.post(message); }, getState: bridge.getState, setState: bridge.setState };
  const chatVisibility = new ChatVisibility();
  const childStrip = createChildStrip(chatVisibility, root, (kind, mode) => emit("ui/display-mode", { kind, mode }));
  function byId(id: string): HTMLElement | null {
    if (id === "app") return root;
    return root.querySelector<HTMLElement>(`[data-role="${id}"]`) ?? root.querySelector<HTMLElement>(`#${id}`);
  }

/** A non-object `displayDefaults` is malformed and reads as absent: the
 * store keeps its defaults (it never reads as a reset to auto). */
function adoptDisplayDefaults(raw: unknown): void {
  if (isPlainObject(raw)) chatVisibility.setDefaults(raw);
}

/** Host-authoritative favorites (configId → values) for the mounted
 * comboboxes; seeded from the show-chat view, patched by the echo. */
let modelFavorites: Record<string, readonly string[]> = {};

// --- Composer ---------------------------------------------
// The mounted composer component owns textarea/Send/Stop, the preferred
// height and the slash child; main dispatches host state into the
// chat-scoped handle and captures the outgoing chat's preferences.

{
  const saved = fieldsOf(vscode.getState?.()).composerHeight;
  if (typeof saved === "number" && Number.isFinite(saved)) {
    viewState.compose.height = Math.min(COMPOSER_MAX_PX, Math.max(COMPOSER_MIN_PX, saved));
    viewState.compose.heightSaved = true;
  }
}

function composerSnapshot(): ComposerState {
  return {
    turnPhase: viewState.session.turnPhase,
    cancelling: viewState.session.cancelling,
    crashed: viewState.session.crashed,
    sessionReady: viewState.session.sessionReady,
    crashSeen: viewState.session.crashSeen,
    loadOverlayUp: viewState.session.loadOverlay.up,
    // A recovery state owns the chat — sending is blocked.
    recoveryBlocked: activeRecoveryCard(viewState) !== null,
    // Browser-only shared acceptance boundary and queue copy.
    sharedQueue: capabilities.sharedQueue === true,
    bannerText: viewState.session.bannerText,
    commands: viewState.session.availableCommands,
    optionsOpen: viewState.session.optionsPanelOpen,
    attachments: viewState.compose.attachments,
    attachSupported: viewState.compose.attachSupported,
    imageUnsupported: viewState.compose.imageUnsupported,
    sendNowOffered: viewState.session.sendNowOffered,
    sendNowDefault: viewState.session.sendNowDefault,
    queued: viewState.compose.queuedPrompts,
  };
}

/** Usage or the agent's commands changed, or the user dismissed it. */
function updateContextNotice(): void {
  const { currentChatId, currentUsage, availableCommands } = viewState.session;
  viewState.handles.contextNotice?.update(memory.contextNotices.of(currentChatId, currentUsage, availableCommands));
}

/** The shell's `#app[data-connection]` fact. A mount with
 * no such attribute (the native VSIX webview) is never treated as not-live. */
function chatConnectionLive(): boolean {
  if (!connectionLive) return false;
  const connection = root.closest<HTMLElement>("#app")?.dataset.connection;
  return connection === undefined || connection === "live";
}

function composerUpdate(): void {
  viewState.compose.handle?.update(composerSnapshot());
}

// --- Context footer + session controls ------------------
// The whole bottom bar — shared pickers, Options opener, context stats —
// renders from the pure statusBar module.









const emit: EmitCommand = (command, ...[fields]) => vscode.postMessage(commandOf(command, fields));

const cards = createChatCards({ root, viewState, byId, emit, composerUpdate });
const header = createChatHeader({
  viewState, byId, emit,
  refreshStatusBar: () => refreshStatusBar(),
  scrollToRow: (rowId) => messageRecords.scrollToRow(rowId),
});

// --- Mounted renderer components ---------------------------
// Per-chat ephemeral disclosure preferences — view-only, never persisted.
const viewPrefs = new ViewPreferences();



/** The sequence the welcome launcher and the add form open with: the chat
 * view's mounted components die with it. */
function teardownChatSurface(): void {
  byId(El.App)!.textContent = "";
  // The strip, recovery banner, composer and mounted components die with the view.
  tearDownChatView(viewState, {
    childStrip,
    disposeChildRecovery: () => header.disposeChildRecovery(),
  });
  viewState.session.currentChatId = "";
}


// --- Recovery card ----------------------------------------
//
// Compact chat-scoped card in the middle region. All copy is the approved
// 06.2-UI-SPEC Copywriting Contract, verbatim; {agent}/{cwd} are the
// host-authorized substitutions, never executable markup.

// The approved sentences are shared with the shell announcement.

/** The stalled card's Restart… when it is still actionable, else the
 * composer, else the new-conversation fallback. */
function focusRestartOpener(): void {
  const opener = byId(El.Timeline)?.querySelector<HTMLElement>("[data-role='stalled-card'] .stalled-restart");
  if (opener !== null && opener !== undefined && opener.isConnected && opener.getAttribute("aria-disabled") !== "true") {
    opener.focus();
    return;
  }
  focusComposerOrNew();
}

function focusComposerOrNew(): void {
  const input = byId("composer-input");
  if (input !== null && !(input as HTMLTextAreaElement).disabled) {
    input.focus();
    return;
  }
  byId("new-conversation")?.focus();
}



// --- Inactivity warning card -------------------------------------------
//
// Independent health DETAIL: the turn/lifecycle truth above is unchanged.
// The copy explains last meaningful progress, the eligible threshold and
// the uncertainty — silence is not proof of a problem, no invented progress.

/** Dismiss the stalled warning: the card's × and the message bar's ✕ send the
 * same intent. */
function dismissStalled(refocus: boolean): void {
  if (viewState.recovery.stalledHealth !== null) viewState.recovery.stalledHealth = { ...viewState.recovery.stalledHealth, dismissed: true };
  emit("chat/dismiss-health", {
    chatId: viewState.session.currentChatId,
    ...(viewState.session.turnIdentity !== null ? { generation: viewState.session.turnIdentity.generation, turnToken: viewState.session.turnIdentity.turnToken } : {}),
  });
  recoveryCards.renderStalledCard();
  if (refocus) focusComposerOrNew();
}


// --- Timeline rendering --------------------------------------
// Row building, keyed updates, the scroll-compensation burst and the empty
// state live in timelineView.ts.

// --- Interaction cards --------------------------------------
//
// Pending cards live in the mounted interactionForms component (keyed
// lifecycle, native semantics); questionTimeline owns question placement.
// Settled audit cards below re-render from the
// host's full-state push.

/** Settled audit cards stay in [data-role='timeline'] as the historical record. */
function renderSettledCards(): void {
  const questions = viewState.interactions.questionTimeline;
  if (!byId(El.Timeline) || questions === undefined) return;
  questions.together(() => {
    for (const c of viewState.interactions.permissionSettled) {
      questions.settle(JSON.stringify(c), () => buildSettledPermissionCard(c, (index) => {
        emit("tool/open-location", { chatId: viewState.session.currentChatId, interactionId: c.interactionId, index });
      }, { openLocation: capabilities.openLocation }),
      c.interactionId, c.afterItemId, false, c.interactionOrder);
    }
    for (const c of viewState.interactions.settledElicitations) {
      let built: HTMLElement | undefined;
      questions.settle(JSON.stringify(c), () => (built = buildSettledElicitationCard(c)), c.interactionId, c.afterItemId, true, c.interactionOrder);
      // Settled cards are mounted through this path, not
      // updateActive — tag their overflowing pre/table once they are attached.
      if (built !== undefined) tagScrollableRegions(built);
    }
    questions.retain(new Set([
      ...viewState.interactions.permissionSettled.map(c => c.interactionId),
      ...viewState.interactions.permissionPending.map(c => c.interactionId),
      ...viewState.interactions.pendingElicitations.map(c => c.interactionId),
      ...viewState.interactions.settledElicitations.map(c => c.interactionId),
    ]));
  });
}

/** Patch the mounted interaction-forms component to the current host state. */
function formsUpdate(): void {
  const waiting = viewState.interactions.permissionPending.length + viewState.interactions.pendingElicitations.length > 0;
  viewState.handles.reviewPanel?.setWaiting(waiting);
  viewState.handles.uncommitted?.setWaiting(waiting);
  viewState.handles.promptSearch?.setWaiting(waiting);
  viewState.handles.savedPrompts?.setWaiting(waiting);
  viewState.handles.ownPrompts?.setWaiting(waiting);
  viewState.handles.timelineView?.setQuestionsWaiting(
    viewState.interactions.pendingElicitations.length,
    viewState.interactions.permissionPending.length,
  );
  viewState.interactions.forms?.update({ permissionPending: viewState.interactions.permissionPending, pendingElicitations: viewState.interactions.pendingElicitations, urlOpenFailures: viewState.interactions.urlOpenFailures, autoApprove: viewState.interactions.autoApprove, partialForms: viewState.interactions.partialForms });
}

function disposeInteractionForms(): void {
  viewState.interactions.forms?.dispose(); // Owned elements/listeners die with the chat view
  viewState.interactions.forms = null;
}

// --- Session options surface ----------------------
//
// Chips row under the banner + the in-pane panel. All option
// state is host-pushed (show-chat tail / session-meta); pendingPicks is a
// view-only optimistic affordance that the next authoritative push replaces.

function findIdOr(id: string): HTMLElement | undefined {
  return byId(id) as HTMLElement | undefined;
}


const messageRecords = createChatMessageRecords({
  root,
  injectedMessages,
  viewState,
  byId,
  findIdOr,
  emit,
});
const {
  renderStatusBarDom,
  emitFavoriteIntent,
  applyOptimisticPick,
  refreshStatusBar,
  refreshStatusBarStats,
  closeOptionsPanel,
  mountOptionsPanel,
  refreshFieldMarkers,
  updateOptionsView,
} = createChatOptionsController({
  viewState,
  capabilities,
  messages: messageRecords.messages,
  ownBar: messageRecords.ownBar,
  emit,
  composerUpdate,
  findIdOr,
  getFavorites: () => modelFavorites,
  header,
  connectionLive: chatConnectionLive,
});

// --- Message dispatch ---

const UPDATE_HANDLERS = {
    "message/set": (msg) => { messageRecords.hostMessages.apply(msg); refreshFieldMarkers(); return; },
    "message/clear": (msg) => { messageRecords.hostMessages.apply(msg); refreshFieldMarkers(); return; },
    "messages": (msg) => { messageRecords.hostMessages.apply(msg); refreshFieldMarkers(); return; },
    "view": (msg) => {
      const nextRootChat = msg.view === "show-chat" ? msg.chatId : undefined;
      if (shownRootChat !== undefined && nextRootChat !== shownRootChat) lastSeen.leave(shownRootChat);
      if (nextRootChat !== undefined && nextRootChat !== shownRootChat) lastSeen.arrive(nextRootChat);
      shownRootChat = nextRootChat;
      // The defaults are global: adopted before the view mounts, so every
      // scope it reads a mode for already resolves under them.
      if ("displayDefaults" in msg) adoptDisplayDefaults(msg.displayDefaults);
      // A view render replaces the transcript (chat switch and
      // child selection both land here) — no armed token outlives it.
      pendingBodies.clear();
      // Leaving a displayed child reports its own reading
      // position once, naming that child. A child reporter never reports the
      // root and the root path below is unchanged.
      if (viewState.session.childSelection !== null && viewState.handles.anchorReporter !== null
        && !(msg.view === "show-child" && msg.childId === viewState.session.childSelection.childId)) {
        viewState.handles.anchorReporter.reportNow(viewState.session.currentChatId);
      }
      if (msg.view !== "show-chat") disposeInteractionForms(); // Cards die with the chat view
      if (msg.view !== "show-chat") { viewState.session.optionsView?.dispose(); viewState.session.optionsView = null; }
      // The outgoing chat reports its scroll anchor before the view
      // swap clears the timeline (same-chat re-renders report nothing).
      // Any view re-render destroys open popups — tell the host so
      // the schaltpult.popupOpen key cannot go stale.
      if ((viewState.compose.handle?.slash.open ?? false) || viewState.session.optionsPanelOpen) {
        viewState.session.optionsPanelOpen = false;
        // A show-chat frame validates against the chat the host now displays.
        const popupChatId = msg.view === "show-chat" ? msg.chatId : viewState.session.currentChatId;
        emit("chat/popup-state", { chatId: popupChatId, open: false });
      }
      // The host mirror is authoritative on every show-chat rebuild;
      // applied after the render so it lands on the fresh composer handle.
      let pendingComposerHeight: number | null = null;
        if (msg.view === "show-chat") {
        if (msg.chatId !== viewState.session.currentChatId) {
          reading.reportAnchor(viewState.session.currentChatId);
        } else {
          // Stage 4: a same-chat rebuild must not move the
          // reader. Captured from the live timeline before chatShell replaces it.
          reading.setReadingPosition(reading.captureReadingPosition());
        }
        reading.setScrollExtras({ anchorItemId: msg.anchorItemId ?? null, pinned: msg.pinned === true });
        // Absent on the native path — false, never inherited.
        reading.setShowUnseenMarker(msg.showUnseenMarker === true);
        // Seed before chatShell so the first mounts already show stars.
        modelFavorites = msg.modelFavorites ?? {};
        if (typeof msg.composerHeight === "number" && Number.isFinite(msg.composerHeight)) {
          pendingComposerHeight = msg.composerHeight;
          // VS Code posts COMPOSER_DEFAULT_PX until the user resizes; any other
          // value is the user's own. The browser posts none and keeps its own.
          if (msg.composerHeight !== COMPOSER_DEFAULT_PX) viewState.compose.heightSaved = true;
        }
      } else if (msg.view !== "show-child" || viewState.handles.anchorReporter === null) {
        // Also into a subagent: the way back must find the root's place. A
        // mount with a reporter has reported it while the reader scrolled.
        reading.reportAnchor(viewState.session.currentChatId);
      }
      if (msg.view !== "show-chat") modelFavorites = {}; // never linger across a view switch
      if (msg.view !== "show-chat") reading.setShowUnseenMarker(false); // Browser-only carrier
      if (msg.view !== "show-child") viewState.session.childSelection = null; // Leaving the child view
      if (msg.view === "welcome") setupViews.renderWelcome(msg.catalog, msg.recentAgent, msg.prefill);
      else if (msg.view === "consent") setupViews.renderConsent(msg);
      else if (msg.view === "add-form") setupViews.renderAddForm(msg);
      else if (msg.view === "show-child") {
        messageRecords.childNames.set(`${msg.chatId}\u0000${msg.childId}`, msg.designation.replace(/^Subagent · /, ""));
        childShell.mount(msg);
      }
      else if (msg.view === "show-chat") {
        if (msg.bannerTitle) messageRecords.chatTitles.set(msg.chatId, msg.bannerTitle);
        chatShell.mount(msg.chatId, msg.cwd, msg.draft, msg.bannerTitle, msg.usage, msg);
      }
      // A jump waits for its chat's rows (the snapshot follows the view); another chat drops it.
      if (msg.view === "show-chat" && messageRecords.pendingJump !== null && messageRecords.pendingJump.chatId !== msg.chatId) messageRecords.pendingJump = null;
      if (msg.view === "show-chat") {
        dropForeignRecovery(viewState, msg.chatId); // the host pushes the new chat's state
      }
      if (pendingComposerHeight !== null) {
        viewState.compose.height = pendingComposerHeight;
        viewState.compose.handle?.applyHeight(pendingComposerHeight);
      }
      return;
    },
    "display-defaults": (msg) => {
      adoptDisplayDefaults(msg.displayDefaults);
      return;
    },
    "session-meta": (msg) => {
      // Only the defaults are global; the rest of the frame is per chat.
      if ("displayDefaults" in msg) adoptDisplayDefaults(msg.displayDefaults);
      const change = applySessionMeta(viewState, msg);
      if (change === undefined) return;
      // Write the title SPAN — textContent on the #banner-title flex
      // container would destroy #banner-controls.
      header.setBannerTitle(msg.bannerTitle);
      if (msg.bannerTitle) messageRecords.chatTitles.set(msg.chatId, msg.bannerTitle);
      // The header refresh patches text in place — the
      // transcript scroll and the focused control are never disturbed.
      if (msg.header !== undefined && msg.header !== null) header.patchHeader(msg.header);
      // Full-list replacement: re-evaluate popup (active clamped) AND the
      // Empty-state hint from the same last-pushed list.
      composerUpdate(); // banner/commands ride the composer state snapshot
      viewState.compose.handle?.slash.refreshFromPush();
      // The context stats always update in place; an options push (or
      // pendingPicks change) additionally updates the pickers. Controls-only
      // patching never reaches the footer, and the panel's meta push always
      // carries sessionOptions, so gating the stats on !optionsChanged would
      // leave the footer stale for every real push.
      if (change.optionsChanged) refreshStatusBar();
      refreshStatusBarStats();
      updateContextNotice();
      if (viewState.session.optionsPanelOpen) updateOptionsView();
      return;
    },
    "model-favorites": (msg) => {
      // The host's echo after a toggle — patch stars in place, never a
      // view re-render; a foreign chat's set is not ours to render.
      if (msg.chatId !== viewState.session.currentChatId) return;
      modelFavorites = msg.favorites;
      refreshStatusBar();
      if (viewState.session.optionsPanelOpen) updateOptionsView();
      return;
    },
    "load/overlay": (msg) => {
      if (!applyLoadOverlay(viewState, msg)) return;
      cards.renderLoadOverlay();
      if (!viewState.session.loadOverlay.up) viewState.compose.handle?.focus(); // focus returns to the composer on lift
      return;
    },
    "snapshot": (msg) => {
      reading.renderSnapshot(msg);
      if (messageRecords.pendingJump !== null && messageRecords.pendingJump.chatId === msg.chatId && msg.childId === undefined) {
        const { rowId } = messageRecords.pendingJump;
        messageRecords.pendingJump = null;
        messageRecords.scrollToRow(rowId);
        // The render may still settle its own scroll position; land on the row after it.
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => messageRecords.rowIn(byId(El.Timeline), rowId)?.scrollIntoView({ block: "center" }));
      }
      return;
    },
    "unseen": (msg) => {
      // The current root's marker only — a child transcript
      // and a foreign chat never see this connection's read position.
      if (msg.chatId !== viewState.session.currentChatId || viewState.session.childSelection !== null) return;
      const itemId = reading.showUnseenMarker ? msg.firstUnseen?.itemId ?? null : null;
      const timeline = viewState.handles.timelineView;
      timeline?.setUnseenMarker(itemId);
      if (reading.showUnseenMarker) {
        const away = document.visibilityState === "hidden" || (timeline !== null && timeline.el.clientHeight === 0);
        lastSeen.firstUnseen(msg.chatId, itemId ?? undefined, away);
      }
      return;
    },
    "reveal": (msg) => {
      // The same three-way scope guard as renderSnapshot — a
      // late reveal never moves a transcript that is no longer displayed.
      if (!frameInScope(viewState, msg)) return;
      viewState.handles.timelineView?.scrollToBottom();
      return;
    },
    "child-facts": (msg) => {
      // A strip patch for the displayed child only — it
      // never touches [data-role='timeline'] and never starts a scroll burst.
      if (!frameInScope(viewState, msg)) return;
      childStrip.applyFacts(msg);
      return;
    },
    "child-recovery": (msg) => {
      // The same displayed-child scope guard as child-facts —
      // a foreign, early or retired frame changes nothing.
      if (!frameInScope(viewState, msg)) return;
      header.applyChildRecovery(msg);
      return;
    },
    "op": (msg) => {
      // Three-way scope guard. A child op renders only in
      // the matching displayed child; a root op only in the root view.
      if (!frameInScope(viewState, msg)) return;
      {
        const item = msg.op.kind === "append" ? msg.op.item : undefined;
        const id = msg.op.kind === "patch" ? msg.op.id : undefined;
        const rowPatch = msg.op.kind === "patch" ? msg.op.patch : undefined;
        const removeId = msg.op.kind === "remove" ? msg.op.id : undefined;
        const tv = viewState.handles.timelineView;
        if (tv !== null) {
          tv.apply(() => {
            if (item) { tv.append(item); if (item.id !== undefined) viewState.interactions.questionTimeline?.anchorAppended(item.id); }
            else if (id) tv.patch(id, rowPatch ?? {});
            else if (removeId) tv.remove(removeId);
          });
          // A toned notice or crash row also gets a record entry in the bar.
          if (item !== undefined) messageRecords.raiseRecord(msg.chatId, msg.childId, item);
          if (removeId !== undefined) messageRecords.dropRecordRow(msg.chatId, msg.childId, removeId);
        }
      }
      return;
    },
    "turn": (msg) => {
      const change = applyTurn(viewState, msg);
      if (change === undefined) return;
      viewState.handles.timelineView?.setTurnRunning(viewState.session.turnPhase !== "idle");
      const patch = headerPatchOf(msg);
      if (patch.stateWord !== undefined) header.setBannerState(patch.stateWord);
      if (typeof msg.backgroundText === "string") header.setBannerBackground(msg.backgroundText, msg.backgroundItems);
      if (patch.forkOffered !== undefined) viewState.handles.visibilityControls?.setForkOffered(patch.forkOffered);
      if (patch.account !== undefined) viewState.handles.visibilityControls?.setAccount(patch.account);
      if (typeof msg.ready === "boolean") {
        if (msg.ready) viewState.handles.timelineView?.resetReconnect();
        // The guidance names the starting state until ready.
        if (change.readyChanged) viewState.handles.timelineView?.refreshEmpty();
        // The bar's pending pill is readiness-scoped.
        if (change.readyChanged) refreshStatusBar();
      }
      // A new turn ends the "current" life of the previous turn's records.
      if (change.newTurn) {
        messageRecords.clearRecords(msg.chatId);
        updateContextNotice();
      }
      recoveryCards.renderRestartCard(); // The confirmation follows the live turn phase
      recoveryCards.renderStalledCard(); // The warning is turn-scoped detail
      composerUpdate();
      return;
    },
    "background": (msg) => {
      if (msg.chatId !== viewState.session.currentChatId) return;
      header.setBannerBackground(msg.text, msg.items);
      return;
    },
    "prompt-error": (msg) => {
      if (msg.chatId !== viewState.session.currentChatId) return;
      // The failure notice row arrives as a host op (aggregate
      // hostAppend) — only the draft recovery is renderer-side; the composer
      // closes the popup and re-evaluates the hint, never opening one.
      viewState.compose.handle?.onPromptError(msg.draft);
      return;
    },
    "chat-attachments": (msg) => {
      // Display-only mirror — chips and the attach offer
      // render purely from this push (ids + sanitized names, never paths).
      if (!applyAttachments(viewState, msg)) return;
      composerUpdate();
      return;
    },
    "queued-prompts": (msg) => {
      // Full-state push — the chip/strip/live region render
      // purely from it (reload/replay determinism by construction).
      if (!applyQueuedPrompts(viewState, msg)) return;
      composerUpdate();
      if (viewState.session.optionsPanelOpen) updateOptionsView();
      return;
    },
    "queued-prompt-text": (msg) => {
      // Connection-scoped answer to chat/queue-show; foreign chats ignore it.
      if (msg.chatId !== viewState.session.currentChatId) return;
      viewState.compose.handle?.queuedTextResult(
        msg.id,
        msg.status === "present" ? { status: "present", text: msg.text } : { status: "absent" },
      );
      return;
    },
    "chat-prompts": (msg) => {
      if (msg.chatId === viewState.session.currentChatId) viewState.handles.promptSearch?.show(msg);
      return;
    },
    "saved-prompts": (msg) => {
      if (msg.chatId === viewState.session.currentChatId) viewState.handles.savedPrompts?.show(msg);
      return;
    },
    "continue-options": (msg) => {
      if (msg.chatId === viewState.session.currentChatId) viewState.handles.continueWith?.show(msg);
      return;
    },
    "chat-files": (msg) => {
      if (msg.chatId === viewState.session.currentChatId) viewState.compose.handle?.files.listing(msg.path, msg.entries);
      return;
    },
    "submission-state": (msg) => {
      // Shell-owned acceptance answer for this connection.
      if (msg.chatId !== viewState.session.currentChatId) return;
      if (msg.state === "accepted") viewState.handles.timelineView?.messageSent();
      viewState.compose.handle?.acceptance(msg.state);
      return;
    },
    "attachments-unavailable": (msg) => {
      // A host-refused handle stays visible and truthful. Only
      // displayed chips whose id the host named change; a later authoritative
      // chat-attachments push still replaces the whole list.
      if (applyAttachmentsUnavailable(viewState, msg)) composerUpdate();
      return;
    },
    [DRAFT_RECOVERED]: (msg) => {
      // The host already committed this tab's draft; the
      // renderer only mirrors it and never posts `chat/draft`.
      if (msg.chatId !== viewState.session.currentChatId) return;
      const handle = viewState.compose.handle;
      if (handle === null || handle === undefined) return;
      if (msg.source === "continue") {
        // The frame carries the conversation alone; the renderer joins it
        // with its own text and reports the joined draft like any edit.
        if (!handle.applyContinueDraft(msg.text)) {
          messageRecords.appendNoticeRow(msg.chatId, undefined, "warning", messageText("continue.draft-exists", { limit: MAX_DRAFT_TEXT_LENGTH }));
        }
        return;
      }
      // A restore-tail mirror must not overwrite a newer local edit;
      // a failed-work recovery is the host-authoritative merged draft.
      handle.setRecoveredDraft(msg.text, msg.source === "recovery");
      return;
    },
    "close/confirm": (msg) => {
      cards.renderCloseConfirm(msg);
      return;
    },
    "auth": (msg) => {
      authCard.render(msg);
      return;
    },
    "recovery": (msg) => {
      // Root-owned cards never render while a child is
      // displayed — the restricted child view ships no root surfaces.
      const change = applyRecovery(viewState, msg);
      if (change === undefined) return;
      if (change.confirmOpened) viewState.recovery.recoveryFocusPending = "confirm";
      recoveryCards.renderRecoveryCard();
      recoveryCards.renderRestartCard(); // A recovery state supersedes the restart confirmation
      recoveryCards.renderStalledCard(); // Recovery truth supersedes the warning detail
      return;
    },
    "restart": (msg) => {
      const change = applyRestart(viewState, msg);
      if (change === undefined) return;
      // Focus moves once on unarmed→armed, never per re-render.
      if (change.armed) viewState.recovery.restartFocusPending = true;
      recoveryCards.renderRestartCard();
      return;
    },
    "turn-health": (msg) => {
      if (!applyTurnHealth(viewState, msg)) return;
      recoveryCards.renderStalledCard();
      return;
    },
    "interactions": (msg) => {
      if (!applyInteractions(viewState, msg)) return;
      viewState.handles.timelineView?.apply(() => {
        formsUpdate();
        renderSettledCards();
      });
      return;
    },
    "url-open-result": (msg) => {
      if (!applyUrlOpenResult(viewState, msg)) return;
      formsUpdate();
      return;
    },
    "open-location-result": (msg) => {
      // Inline open-failure notice on the tool row —
      // textContent only, never a modal, keyed per (id, locationIndex). The
      // id is a toolCallId for tool-row opens or an interactionId for
      // permission-card opens — both surfaces show the notice.
      if (msg.chatId !== viewState.session.currentChatId) return;
      const id = typeof msg.toolCallId === "string"
        ? msg.toolCallId
        : typeof msg.interactionId === "string" ? msg.interactionId : "";
      if (id === "") return;
      // Pending permission cards live in [data-role='bottom']'s interactions area now —
      // scope the notice lookup to the whole app.
      const appRoot = byId(El.App);
      const scope = typeof msg.toolCallId === "string"
        ? appRoot?.querySelector<HTMLElement>(`[data-tool-call-id="${cssEscape(msg.toolCallId)}"]`)
        : appRoot?.querySelector<HTMLElement>(`[data-interaction-id="${cssEscape(msg.interactionId!)}"]`);
      if (!scope) return;
      const key = `${id}:${msg.locationIndex}`;
      const existing = scope.querySelector<HTMLElement>(`[data-open-loc-key="${cssEscape(key)}"]`);
      if (msg.ok) {
        existing?.remove();
        return;
      }
      const line = existing ?? h("div", "open-failure");
      line.dataset.openLocKey = key;
      line.setAttribute("aria-live", "polite");
      line.textContent = `Couldn't open ${msg.path}: ${msg.reason ?? "open failed"}`;
      if (!existing) scope.appendChild(line);
      return;
    },
    "captured/copy-outcome": (msg) => {
      // Chat-scoped and toolCallId-keyed, exactly like the
      // open-location-result guards above. The same displayed-scope
      // guard as a child op, so the displayed child's row is reachable.
      if (!frameInScope(viewState, msg)) return;
      viewState.handles.timelineView?.copyOutcome(msg.chatId, msg.toolCallId, msg.field, msg.outcome);
      return;
    },
    "captured/answer": (msg) => {
      // The same scoped and keyed-row guards as
      // open-location-result and the copy outcome; no body text on this frame.
      if (!frameInScope(viewState, msg)) return;
      if (viewState.handles.timelineView === null) return;
      // The host rechecks the full owner tuple on the handle
      // and releases the body under it, so the page arms the token before
      // asking. A copy-text frame for an unarmed token never reaches the
      // clipboard; the browser only forwards bounded ids.
      pendingBodies.arm(msg.token, { chatId: msg.chatId, toolCallId: msg.toolCallId, field: msg.field });
      emit("captured/copy", { token: msg.token, chatId: msg.chatId, toolCallId: msg.toolCallId, field: msg.field });
    },
    "captured/copy-text": (msg) => {
      // The page performs the clipboard write the host cannot
      // reach, then reports only its verdict. Never a local success: the row
      // moves only on the host's captured/copy-outcome frame.
      if (!frameInScope(viewState, msg)) return;
      const pending = pendingBodies.get(msg.token);
      if (pending === undefined || pending.chatId !== msg.chatId
        || pending.toolCallId !== msg.toolCallId || pending.field !== msg.field) return;
      pendingBodies.take(msg.token);
      const ack = (outcome: "copied" | "failed" | "no-adapter"): void => {
        emit("captured/copy-result", { chatId: msg.chatId, toolCallId: msg.toolCallId, field: msg.field, outcome });
      };
      const bridge = capabilities.copyText;
      if (bridge === undefined) {
        ack("no-adapter");
        return;
      }
      try {
        bridge(msg.text).then(
          result => ack(result === "copied" ? "copied" : "failed"),
          () => ack("failed"),
        );
      } catch {
        // A bridge that throws instead of rejecting is still a failed copy;
        // the armed row must never stay at `Copy…`.
        ack("failed");
      }
      return;
    },
    "captured/refused": (msg) => {
      // A refusal is terminal for the token it names, even when
      // a scope guard keeps the refusal itself off the DOM.
      pendingBodies.dropWhere(entry => entry.chatId === msg.chatId
        && entry.toolCallId === msg.toolCallId && entry.field === msg.field);
      if (!frameInScope(viewState, msg) || viewState.handles.timelineView === null) return;
      // The code is mapped to a fixed literal in the row; never echoed.
      viewState.handles.timelineView.copyOutcome(msg.chatId, msg.toolCallId, msg.field, "failed");
      return;
    },
    "option-error": (msg) => {
      // The optimistic picks are dropped; the sentence travels as a host
      // field message (4B).
      if (!applyOptionError(viewState, msg)) return;
      refreshStatusBar();
      if (viewState.session.optionsPanelOpen) updateOptionsView();
      return;
    },
    "notice": (msg) => {
      // A chat-scoped refusal or stale confirmation is a
      // timeline notice row, never a second card; legacy notices keep theirs.
      // A child-scoped notice (the stale-action sentence)
      // renders in the displayed child's transcript, never in the root view.
      if (msg.chatId !== undefined) {
        if (msg.childId !== undefined) {
          if (msg.chatId !== viewState.session.currentChatId || viewState.session.childSelection === null || viewState.session.childSelection.childId !== msg.childId) return;
          if (msg.tone !== undefined) {
            // An error outcome for this child (the failed
            // cancel send) leaves no pending fact coming, so the confirmed
            // episode ends and the strip offers the cancel control again.
            if (msg.tone === "error") childStrip.cancelFailed(msg.chatId, msg.childId);
            messageRecords.appendNoticeRow(msg.chatId, msg.childId, msg.tone, msg.text);
            return;
          }
        }
        if (msg.chatId !== viewState.session.currentChatId || viewState.session.childSelection !== null) return;
        if (msg.tone !== undefined) {
          // An error notice answers the activation it refused; re-arm the
          // crash-row Reconnect so the user can retry once the cause is fixed.
          if (msg.tone === "error") {
            if (msg.code === "session.rewind-failed") viewState.handles.timelineView?.restoreRewindActions();
            viewState.handles.timelineView?.resetReconnect();
          }
          messageRecords.appendNoticeRow(msg.chatId, undefined, msg.tone, msg.text);
          return;
        }
      }
      messageRecords.raise(noticeMessage(msg, messageRecords.now()));
      return;
    },
    "remove/confirm-card": (msg) => {
      cards.renderRemoveConfirmCard(msg);
      return;
    },
  } satisfies { [K in ChatMountTag]: UpdateHandler<K> };

const UPDATE_HANDLER_MAP: ReadonlyMap<string, (msg: HostMessage) => void> =
  new Map(Object.entries(UPDATE_HANDLERS) as [string, (msg: HostMessage) => void][]);

function update(data: unknown): void {
  if (disposed) return;
  const msg = data as HostMessage;
  if (!msg || typeof msg !== "object") return;
  UPDATE_HANDLER_MAP.get(msg.t)?.(msg);
  if (msg.t === "view") messageRecords.messages.refresh(); // the labels follow the view
  messageRecords.keepBarLast();
}
const authCard = createAuthCard({
  byId,
  app: () => root,
  currentChatId: () => viewState.session.currentChatId,
  composer: () => viewState.compose.handle,
  emit,
  copyText: capabilities.copyText,
});
const childShell = createChildShell({
  viewState,
  capabilities,
  chatVisibility,
  viewPrefs,
  childStrip,
  byId,
  emit,
  header,
  formsUpdate,
  renderSettledCards,
});
const chatShell = createChatShell({
  memory,
  viewState,
  capabilities,
  chatVisibility,
  viewPrefs,
  lastSeen,
  childStrip,
  byId,
  emit,
  header,
  formsUpdate,
  renderLoadOverlay: cards.renderLoadOverlay,
  renderStatusBarDom,
  applyOptimisticPick,
  emitFavoriteIntent,
  closeOptionsPanel,
  mountOptionsPanel,
  markerFor: (field: FieldRef) => messageRecords.messages.markerFor(field),
  notice: text => { messageRecords.appendNoticeRow(viewState.session.currentChatId, undefined, "warning", text); },
  findIdOr,
  composerUpdate,
  chatConnectionLive,
  ...(now !== undefined ? { now } : {}),
  updateContextNotice,
  persistComposerHeight: (px) => { vscode.setState?.({ composerHeight: px }); },
});
const setupViews = createSetupViews({
  viewState,
  capabilities,
  chatShell,
  byId,
  emit,
  teardownChatSurface,
});
const recoveryCards = createRecoveryCards({
  viewState,
  byId,
  emit,
  composerUpdate,
  focusComposerOrNew,
  focusRestartOpener,
  dismissStalled,
});
const reading = createChatReadingPosition({
  viewState,
  capabilities,
  emit,
  lastSeen,
  pruneRecords: (chatId, childId) => messageRecords.pruneRecords(chatId, childId),
  renderSettledCards,
  formsUpdate,
  recoveryCards,
});
const onChatKey = (event: Event): void => handleChatKey(viewState, capabilities, event as KeyboardEvent);
root.addEventListener("keydown", onChatKey);
const unsubscribe = bridge.subscribe(update);
bridge.ready();
return { update,
  /** The shell's bar changed: re-place the picker markers in this view (web app). */
  refreshMarkers(): void { refreshFieldMarkers(); },
  /** The displayed chat's "Saved prompts" (the web app's command palette). */
  openSavedPrompts(): void { openSavedPrompts(viewState); },
  /** "Uncommitted changes", at one file (the web app's right column). */
  openUncommitted(path?: string): void { openUncommitted(viewState, path); },
  /** From outside the view, as from the web app's right column. */
  goToRow: header.revealRow,
  /** The browser shell's connection changed; the VS Code webview has none. */
  setConnectionLive(live: boolean): void {
    connectionLive = live;
    if (disposed) return;
    viewState.handles.promptSearch?.setConnectionLive(live);
    viewState.handles.savedPrompts?.setConnectionLive(live);
    viewState.handles.continueWith?.setConnectionLive(live);
    if (live) {
      viewState.compose.handle?.files.connected();
    } else {
      clearPendingPicks(viewState);
      refreshStatusBar();
      if (viewState.session.optionsPanelOpen) updateOptionsView();
    }
    // The composer queue redraws its controls from the live connection fact
    // (a pending disclosure keeps its own aria-disabled).
    composerUpdate();
  },
  /** The Duplicate action flushes the pending viewport first. */
  flushAnchor(): void { viewState.handles.anchorReporter?.flush(); },
  /** The host retired the displayed chat: cancel its pending viewport report
   * and forget it. The mount stays for the welcome or successor presentation. */
  retire(): void {
    if (disposed) return;
    viewState.session.currentChatId = "";
    disposeAnchorReporter(viewState);
  },
  dispose() {
  if (disposed) return;
  disposed = true;
  if (shownRootChat !== undefined) lastSeen.leave(shownRootChat);
  // Clear while the store is still reachable, before the root empties.
  pendingBodies.clear();
  reading.clearReadingPosition();
  root.removeEventListener("keydown", onChatKey);
  unsubscribe();
  tearDownChatView(viewState, {
    childStrip,
    disposeChildRecovery: () => header.disposeChildRecovery(),
  });
  messageRecords.unbind();
  if (messageRecords.ownBar) messageRecords.messages.dispose();
  else {
    for (const key of [...messageRecords.ownedKeys]) messageRecords.messages.clear(key);
    messageRecords.hostMessages.reset();
  }
  messageRecords.ownedKeys.clear();
  root.textContent = "";
  root.classList.remove("chat-mount");
} };


}
