// N-2: the per-chat view state `mountChatView` and its two shells share.
//
// `mountChatView` creates one `ChatViewState` and hands the same object to the
// chat shell and the child shell; both read and write its fields directly, so
// there are no getter/setter pairs and a new field is added here only. The
// two shells reset the per-chat part on a chat switch through the named
// functions at the bottom of this module, which share one common reset.

import type {
  PendingInteractionCard,
  SettledElicitationCard,
  SettledPermissionCard,
  UsageView,
  AuthAccountView,
} from "../wire/protocol.js";
import { COMPOSER_DEFAULT_PX, type Composer } from "./composer.js";
import type { QueuedPromptsView } from "./composerQueue.js";
import type { InteractionForms } from "./interactionForms.js";
import type { createQuestionTimeline } from "./questionTimeline.js";
import type { SessionOptionsLite } from "./statusBar.js";
import type { OptionsView } from "./optionsView.js";
import type { TimelineView } from "./timelineView.js";
import type { JumpToLatest } from "./jumpToLatest.js";
import type { AnchorReporter, AnchorValue } from "./anchorReporter.js";
import type { SlashCommandLite } from "./slashController.js";
import type { AttachmentView } from "./attachmentChips.js";

type PendingPermissionCard = Extract<PendingInteractionCard, { kind: "permission" }>;
type PendingElicitationCard = Extract<PendingInteractionCard, { kind: "elicitation" }>;
type SettledElicitationView = SettledElicitationCard;
type SettledPermissionCardView = SettledPermissionCard;

type RecoveryCardState = {
  chatId: string;
  kind: "open-failed" | "restore-failed" | "unsupported" | "gone" | "none";
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  confirmNewSession?: boolean;
};

type RestartCardState = {
  chatId: string;
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  confirmRestart: true;
};

type StalledHealthState = { chatId: string; thresholdSeconds: number; secondsSinceProgress: number; dismissed: boolean };

/** Which chat (and, in the restricted child view, which child) is displayed,
 * the turn it is in, and the header/footer facts the host pushed for it. */
export type SessionState = {
  currentChatId: string;
  /** The displayed child target — non-null only in the restricted child view
   * (the root transcript is not displayed then). */
  childSelection: { chatId: string; childId: string } | null;
  /** Composer button derived purely from host-sent turn phase. */
  turnPhase: string;
  /** The displayed turn's captured-cancel identity — captured at action
   * construction from the host's turn facts, never re-derived. */
  turnIdentity: { generation: number; turnToken: number } | null;
  /** True between the Stop click and the next turn-phase op — blocks repeat cancels. */
  cancelling: boolean;
  crashed: boolean;
  /** A crash timeline item was seen for this chat — the crash row + Reconnect
   * own the explanation, not the becoming-ready title. */
  crashSeen: boolean;
  /** A started chat whose session is not ready yet — the composer disables
   * with an accessible reason instead of accepting input. */
  sessionReady: boolean;
  /** The header's agent display name — the refreshed empty state
   * names who is starting. */
  sessionAgentName: string;
  /** Banner title — the composer placeholder advertises commands with it. */
  bannerText: string;
  /** Latest per-chat usage (session-meta / show-chat tail); the status bar renders it. */
  currentUsage: UsageView | null;
  availableCommands: SlashCommandLite[] | null;
  /** Host-pushed options meta for the focused chat. */
  sessionOptions: SessionOptionsLite | null;
  /** Host fact: the Send now control is offered (live v2 connection and busy for send). */
  sendNowOffered: boolean;
  /** Host fact: Enter's busy-send mode is send-now while the control is offered. */
  sendNowDefault: boolean;
  /** Host-owned load-overlay state for the focused chat — the renderer is
   * stateless; this is the last pushed host state. */
  loadOverlay: { up: boolean; label: string };
  /** Panel open is renderer view state; the pending picks are a view-only
   * affordance — the host state always wins on push. */
  optionsPanelOpen: boolean;
  /** The mounted options-view component owns the panel's native
   * selects; intents are chat-scoped and die with the view. */
  optionsView: OptionsView | null;
  pendingPicks: Record<string, string>;
};

/** Host-pushed permission and elicitation cards — the renderer is stateless;
 * these are the last pushed host state, and every card is a pure function of it. */
export type InteractionState = {
  questionTimeline: ReturnType<typeof createQuestionTimeline> | undefined;
  permissionPending: PendingPermissionCard[];
  permissionSettled: SettledPermissionCardView[];
  autoApprove: boolean;
  /** The above-composer elicitation queue (oldest first). */
  pendingElicitations: PendingElicitationCard[];
  /** The mounted interaction-forms component owns the keyed card
   * lifecycle in #interaction-slot; intents are chat-scoped. */
  forms: InteractionForms | null;
  /** Frozen elicitation audit cards (settled pushes). */
  settledElicitations: SettledElicitationView[];
  /** Opener failure lines keyed by interactionId (host-pushed, cleared on ok). */
  urlOpenFailures: Record<string, string>;
};

/** The composer and everything displayed around it. */
export type ComposeState = {
  /** The mounted composer component (null outside the chat view). */
  handle: Composer | null;
  owner: "active-chat" | "replacement-selection";
  /** Preferred height in px — host-mirrored, applied to every mount. */
  height: number;
  /** True once the height is the user's own preference (a
   * persisted state, an explicit resize, or a host-mirrored non-default). The
   * refreshed composer auto-grows until this flips. */
  heightSaved: boolean;
  /** Host-pushed chip DTOs + attach capability view for the focused chat —
   * display-only mirror, never a renderer-local list. */
  attachments: AttachmentView[];
  attachmentNotices: { id: string; name: string; text: string }[];
  attachSupported: boolean | null;
  /** The focused chat has an image draft on a promptImage=false connection. */
  imageUnsupported: boolean;
  /** Host-pushed queued-prompt projection for the focused chat — display-only
   * mirror, never a renderer-local queue. */
  queuedPrompts: QueuedPromptsView;
};

/** Mounted view handles: each dies with the view that created it. */
export type ViewHandles = {
  /** The mounted timeline view — null outside the chat view. */
  timelineView: TimelineView | null;
  /** The browser-only debounced viewport reporter and the timeline listener it
   * owns — both die with the timeline view. */
  anchorReporter: AnchorReporter | null;
  anchorScroll: { element: HTMLElement; listener: () => void } | null;
  /** The return-to-latest control — dies with its timeline view. */
  jumpToLatest: JumpToLatest | null;
  /** The child shell's middle region; the child recovery banner installs before it. */
  childRecoveryAnchor: HTMLElement | null;
  /** The banner's visibility-menu subscription; dies with the view. */
  visibilityControls: { setForkOffered(offered: boolean): void; setAccount(account: AuthAccountView | null): void; dispose(): void } | null;
};

/** Host-pushed recovery, restart and stall cards plus their one-shot focus
 * flags. The card states are keyed by `chatId`, so they survive a chat switch. */
export type RecoveryState = {
  /** Host-pushed recovery card state — pure function of the
   * last push; the card re-renders after every snapshot rebuild. */
  recoveryCard: RecoveryCardState | null;
  /** Host-pushed armed Restart confirmation for a live turn. */
  restartState: RestartCardState | null;
  /** Host-pushed inactivity health for the named chat (null = healthy).
   * Independent detail — never a turn/lifecycle replacement. */
  stalledHealth: StalledHealthState | null;
  /** One focus move per recovery transition — never per re-render. */
  restartFocusPending: boolean;
  restartFallbackFocus: boolean;
  recoveryFocusPending: "confirm" | "dismiss" | undefined;
};

export type ChatViewState = {
  session: SessionState;
  interactions: InteractionState;
  compose: ComposeState;
  handles: ViewHandles;
  recovery: RecoveryState;
};

/** The reading position of the displayed timeline, for an anchor reporter's `read`.
 * Both shells (root and child) report the same viewport fact. */
export function timelineAnchorRead(viewState: ChatViewState): AnchorValue | undefined {
  const timelineView = viewState.handles.timelineView;
  if (timelineView === null) return undefined;
  // A hidden surface has no layout — its geometry is not a fact.
  if (timelineView.el.clientHeight === 0) return undefined;
  const anchorItemId = timelineView.anchorFromViewport();
  return { ...(anchorItemId !== undefined ? { anchorItemId } : {}), pinned: timelineView.nearBottom() };
}

/** The state of a mount that has presented nothing yet. */
export function createChatViewState(): ChatViewState {
  return {
    session: {
      currentChatId: "",
      childSelection: null,
      turnPhase: "idle",
      turnIdentity: null,
      cancelling: false,
      crashed: false,
      crashSeen: false,
      sessionReady: true,
      sessionAgentName: "",
      bannerText: "",
      sendNowOffered: false,
      sendNowDefault: false,
      currentUsage: null,
      availableCommands: null,
      sessionOptions: null,
      loadOverlay: { up: false, label: "" },
      optionsPanelOpen: false,
      optionsView: null,
      pendingPicks: {},
    },
    interactions: {
      questionTimeline: undefined,
      permissionPending: [],
      permissionSettled: [],
      autoApprove: false,
      pendingElicitations: [],
      forms: null,
      settledElicitations: [],
      urlOpenFailures: {},
    },
    compose: {
      handle: null,
      owner: "active-chat",
      height: COMPOSER_DEFAULT_PX,
      heightSaved: false,
      attachments: [],
      attachmentNotices: [],
      attachSupported: null,
      imageUnsupported: false,
      queuedPrompts: { count: 0, items: [] },
    },
    handles: {
      timelineView: null,
      anchorReporter: null,
      anchorScroll: null,
      jumpToLatest: null,
      childRecoveryAnchor: null,
      visibilityControls: null,
    },
    recovery: {
      recoveryCard: null,
      restartState: null,
      stalledHealth: null,
      restartFocusPending: false,
      restartFallbackFocus: false,
      recoveryFocusPending: undefined,
    },
  };
}

/** What a presentation seeds the per-chat view with: the chat shell reads it
 * from the `show-chat` view and its meta, the child shell uses the constants
 * of `CHILD_SEED`. */
export type ChatSeed = {
  agentName: string;
  bannerText: string;
  usage: UsageView | null;
  availableCommands: SlashCommandLite[] | null;
  autoApprove: boolean;
  loadOverlay: { up: boolean; label: string };
};

/** The restricted child view has no header, banner, usage, commands, auto-approve
 * toggle or load overlay: the seed is empty. A fresh object per call so no two
 * resets share a `loadOverlay`. */
function childSeed(): ChatSeed {
  return {
    agentName: "",
    bannerText: "",
    usage: null,
    availableCommands: null,
    autoApprove: false,
    loadOverlay: { up: false, label: "" },
  };
}

/** The reset both shells perform: the per-chat session/turn, interaction,
 * options-panel and attachment/queue state of a freshly presented chat.
 * Deliberately NOT here: `session.childSelection` (set by the child shell
 * only), `session.sessionOptions` and `session.optionsView`, the composer
 * handle, owner and height, every mounted handle, and the recovery state. */
function resetPerChat(state: ChatViewState, chatId: string, seed: ChatSeed): void {
  const { session, interactions, compose } = state;
  session.currentChatId = chatId;
  session.turnPhase = "idle";
  session.turnIdentity = null;
  session.cancelling = false;
  session.crashed = false;
  session.sessionReady = true;
  session.sessionAgentName = seed.agentName;
  session.sendNowOffered = false;
  session.sendNowDefault = false;
  session.crashSeen = false;
  session.currentUsage = seed.usage;
  session.availableCommands = seed.availableCommands;
  session.bannerText = seed.bannerText;
  session.optionsPanelOpen = false;
  session.pendingPicks = {};
  session.loadOverlay = seed.loadOverlay;
  interactions.permissionPending = [];
  interactions.permissionSettled = [];
  interactions.autoApprove = seed.autoApprove;
  interactions.pendingElicitations = [];
  interactions.settledElicitations = [];
  interactions.urlOpenFailures = {};
  compose.attachments = []; // the host repushes this chat's list with the view tail
  compose.attachmentNotices = [];
  compose.attachSupported = null;
  compose.imageUnsupported = false;
  compose.queuedPrompts = { count: 0, items: [] }; // Re-pushed on the view tail
}

/** A conversation transcript was (re)presented. On top of the common reset the
 * chat shell takes `sessionOptions` from the view and resets the composer
 * owner and the one-shot recovery/restart focus flags.
 * Left alone: `recovery.recoveryCard`, `recovery.restartState` and
 * `recovery.stalledHealth` (keyed by chatId, they re-render for the chat they
 * name), `session.childSelection` and `session.optionsView`. */
export function resetForChatShell(
  state: ChatViewState,
  chatId: string,
  seed: ChatSeed & { sessionOptions: SessionOptionsLite | null },
): void {
  resetPerChat(state, chatId, seed);
  state.compose.owner = "active-chat";
  state.recovery.restartFocusPending = false;
  state.recovery.restartFallbackFocus = false;
  state.recovery.recoveryFocusPending = undefined;
  state.session.sessionOptions = seed.sessionOptions;
}

/** A restricted child transcript was presented. On top of the common reset
 * (seeded with empty header/banner/usage/commands/overlay) the child shell
 * selects the child, drops the options view and clears the root-owned
 * recovery, restart and stalled cards (restricted set: they are
 * show-chat-only surfaces).
 * Left alone: `session.sessionOptions`, `compose.owner` and the recovery focus
 * flags (`restartFocusPending`, `restartFallbackFocus`, `recoveryFocusPending`). */
export function resetForChildShell(state: ChatViewState, chatId: string, childId: string): void {
  resetPerChat(state, chatId, childSeed());
  state.session.optionsView = null;
  state.session.childSelection = { chatId, childId };
  state.recovery.restartState = null;
  state.recovery.recoveryCard = null;
  state.recovery.stalledHealth = null;
}
