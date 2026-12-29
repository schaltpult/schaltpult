// What a client knows about the chat it displays: plain facts pushed by the
// host, and the one place that applies a host frame to them. No DOM and no
// terminal code; each host renders from this record and keeps its mounted
// handles elsewhere (`src/webview/chatViewState.ts`, `src/tui/`).
//
// Every `apply*` function first checks that the frame belongs to the displayed
// chat. A frame of another chat changes nothing and answers `undefined`.

import { LEGACY_MODE_OPTION_ID, type SessionOptionsView, type SlashCommandView } from "../domain/acpProjection.js";
import type {
  ChatHeaderView,
  HostMessage,
  PendingInteractionCard,
  QueuedPromptDelta,
  QueuedPromptView,
  AutoContinue,
  UsageLimitView,
  RecoveryKind,
  SettledElicitationCard,
  SettledPermissionCard,
  UsageView,
} from "../wire/protocol.js";

export type UrlOpenFailure = { readonly reason: string; readonly times: number };

export type HostFrame<K extends HostMessage["t"]> = Extract<HostMessage, { t: K }>;
type ShowChatFrame = Extract<HostMessage, { t: "view"; view: "show-chat" }>;

export type PendingPermissionCard = Extract<PendingInteractionCard, { kind: "permission" }>;
export type PendingElicitationCard = Extract<PendingInteractionCard, { kind: "elicitation" }>;

export type RecoveryCardFacts = {
  chatId: string;
  kind: RecoveryKind;
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  confirmNewSession?: boolean;
};

type RestartCardFacts = {
  chatId: string;
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  confirmRestart: true;
};

type StalledHealthFacts = { chatId: string; thresholdSeconds: number; secondsSinceProgress: number; dismissed: boolean };

type AttachmentFacts = HostFrame<"chat-attachments">["attachments"][number];

/** The host's full queue push, minus the frame envelope. */
export type QueuedPromptsView = {
  count: number;
  items: QueuedPromptView[];
  lastDelta?: QueuedPromptDelta;
  paused?: true;
  limit?: UsageLimitView;
  autoContinue?: AutoContinue;
  live?: true;
};

/** Which chat (and, in the restricted child view, which child) is displayed,
 * the turn it is in, and the header/footer facts the host pushed for it. */
export type ChatSessionFacts = {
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
  availableCommands: SlashCommandView[] | null;
  /** Host-pushed options meta for the focused chat. */
  sessionOptions: SessionOptionsView | null;
  /** Host fact: the Send now control is offered (live v2 connection and busy for send). */
  sendNowOffered: boolean;
  /** Host fact: Enter's busy-send mode is send-now while the control is offered. */
  sendNowDefault: boolean;
  /** Host-owned load-overlay state for the focused chat; the last pushed state. */
  loadOverlay: { up: boolean; label: string };
  /** A view-only affordance — the host state always wins on push. */
  pendingPicks: Record<string, string>;
};

/** Host-pushed permission and elicitation cards: the last pushed host state,
 * and every card is a pure function of it. */
export type InteractionFacts = {
  permissionPending: PendingPermissionCard[];
  permissionSettled: SettledPermissionCard[];
  autoApprove: boolean;
  /** Oldest first. */
  pendingElicitations: PendingElicitationCard[];
  settledElicitations: SettledElicitationCard[];
  /** Opener failure lines keyed by interactionId (host-pushed, cleared on ok). */
  /** `times`: the same reason twice is still a new failure. */
  urlOpenFailures: Record<string, UrlOpenFailure>;
  /** Retained values of forms the user has not submitted, by interactionId. */
  partialForms: NonNullable<HostFrame<"interactions">["partialForms"]>;
};

/** What surrounds the composer; every field mirrors a host push. */
export type ComposeFacts = {
  attachments: AttachmentFacts[];
  /** null = the connection has not said yet. */
  attachSupported: boolean | null;
  /** The focused chat has an image draft on a promptImage=false connection. */
  imageUnsupported: boolean;
  queuedPrompts: QueuedPromptsView;
};

/** Host-pushed recovery, restart and stall facts, keyed by `chatId`, so they
 * survive a chat switch. */
export type RecoveryFacts = {
  recoveryCard: RecoveryCardFacts | null;
  /** Host-pushed armed Restart confirmation for a live turn. */
  restartState: RestartCardFacts | null;
  /** Host-pushed inactivity health for the named chat (null = healthy).
   * Independent detail — never a turn/lifecycle replacement. */
  stalledHealth: StalledHealthFacts | null;
};

/** The active recovery card that owns the displayed chat, or null. */
export function activeRecoveryCard(model: Pick<ChatModel, "recovery" | "session">): RecoveryCardFacts | null {
  const card = model.recovery.recoveryCard;
  return card !== null && card.chatId === model.session.currentChatId && card.kind !== "none" ? card : null;
}

export type ChatModel = {
  session: ChatSessionFacts;
  interactions: InteractionFacts;
  compose: ComposeFacts;
  recovery: RecoveryFacts;
};

/** A client that has presented nothing yet. */
export function createChatModel(): ChatModel {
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
      pendingPicks: {},
    },
    interactions: {
      permissionPending: [],
      permissionSettled: [],
      autoApprove: false,
      pendingElicitations: [],
      settledElicitations: [],
      urlOpenFailures: {},
      partialForms: {},
    },
    compose: {
      attachments: [],
      attachSupported: null,
      imageUnsupported: false,
      queuedPrompts: { count: 0, items: [] },
    },
    recovery: { recoveryCard: null, restartState: null, stalledHealth: null },
  };
}

// --- Presentation ------------------------------------------------------------

/** What a presentation seeds the per-chat facts with. */
export type ChatSeed = {
  agentName: string;
  bannerText: string;
  usage: UsageView | null;
  availableCommands: SlashCommandView[] | null;
  autoApprove: boolean;
  loadOverlay: { up: boolean; label: string };
};

/** The seed a `show-chat` view carries. The header projection's title wins;
 * `bannerTitle` is only the headerless fallback. */
export function chatSeedOf(
  frame: Partial<Pick<ShowChatFrame, "header" | "bannerTitle" | "usage" | "availableCommands" | "sessionOptions" | "autoApprove" | "loadInProgress" | "loadLabel">>,
): ChatSeed & { sessionOptions: SessionOptionsView | null } {
  const header = frame.header ?? null;
  return {
    agentName: header?.agent ?? "",
    bannerText: header !== null ? header.title : frame.bannerTitle ?? "",
    usage: frame.usage ?? null,
    availableCommands: frame.availableCommands ?? null,
    sessionOptions: frame.sessionOptions ?? null,
    autoApprove: frame.autoApprove === true,
    loadOverlay: { up: frame.loadInProgress === true, label: frame.loadLabel ?? "" },
  };
}

/** The restricted child view has no header, usage, commands, auto-approve
 * toggle or load overlay. A fresh object per call so no two resets share a
 * `loadOverlay`. */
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

/** The reset every presentation performs. Deliberately NOT here:
 * `session.childSelection`, `session.sessionOptions`, `partialForms` (the
 * interactions push that follows replaces them) and the recovery facts. */
function resetPerChat({ session, interactions, compose }: ChatModel, chatId: string, seed: ChatSeed): void {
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
  session.pendingPicks = {};
  session.loadOverlay = seed.loadOverlay;
  interactions.permissionPending = [];
  interactions.permissionSettled = [];
  interactions.autoApprove = seed.autoApprove;
  interactions.pendingElicitations = [];
  interactions.settledElicitations = [];
  interactions.urlOpenFailures = {};
  compose.attachments = []; // the host repushes this chat's list with the view tail
  compose.attachSupported = null;
  compose.imageUnsupported = false;
  compose.queuedPrompts = { count: 0, items: [] }; // Re-pushed on the view tail
}

/** A conversation transcript was (re)presented. The recovery facts are left
 * alone: they are keyed by chatId and render for the chat they name. So is
 * `session.childSelection`, which the view frame clears before this. */
export function presentChat(model: ChatModel, chatId: string, seed: ChatSeed & { sessionOptions: SessionOptionsView | null }): void {
  resetPerChat(model, chatId, seed);
  model.session.sessionOptions = seed.sessionOptions;
}

/** A restricted child transcript was presented: select the child and drop the
 * root-owned recovery, restart and stalled facts (show-chat-only surfaces). */
export function presentChild(model: ChatModel, chatId: string, childId: string): void {
  resetPerChat(model, chatId, childSeed());
  model.session.childSelection = { chatId, childId };
  model.recovery.restartState = null;
  model.recovery.recoveryCard = null;
  model.recovery.stalledHealth = null;
}

/** A crash row was shown: the row and its Reconnect own the explanation. */
export function noteCrashRow({ session }: ChatModel): void {
  session.crashed = true;
  session.crashSeen = true;
}

/** After a `show-chat`: another chat's recovery and restart cards are gone;
 * the host pushes the new chat's state. */
export function dropForeignRecovery({ recovery }: ChatModel, chatId: string): void {
  if (recovery.recoveryCard !== null && recovery.recoveryCard.chatId !== chatId) recovery.recoveryCard = null;
  if (recovery.restartState !== null && recovery.restartState.chatId !== chatId) recovery.restartState = null;
}

// --- Scope guards ------------------------------------------------------------

/** The three-way guard of every transcript frame: a child frame belongs to the
 * matching displayed child only, a root frame to the root view only. */
export function frameInScope({ session }: ChatModel, frame: { chatId: string; childId?: string }): boolean {
  if (frame.chatId !== session.currentChatId) return false;
  const child = session.childSelection;
  return frame.childId === undefined
    ? child === null
    : child !== null && child.chatId === frame.chatId && child.childId === frame.childId;
}

/** Root-owned cards never render while a child is displayed. */
const showsRoot = (model: ChatModel, chatId: string): boolean => frameInScope(model, { chatId });
const showsChat = ({ session }: ChatModel, chatId: string): boolean => chatId === session.currentChatId;

// --- Session and turn --------------------------------------------------------

export function isLivePhase(phase: string): boolean {
  return phase === "running" || phase === "cancelRequested";
}

/** `newTurn`: a turn started; records of the previous turn are no longer current. */
type TurnChange = { readyChanged: boolean; newTurn: boolean };

/** The header facts a turn frame may patch. Absent facts stay absent. */
type HeaderPatch = Partial<Pick<ChatHeaderView, "stateWord" | "account" | "quota" | "forkOffered">>;

export function headerPatchOf(frame: HostFrame<"turn">): HeaderPatch {
  return {
    ...(typeof frame.stateWord === "string" ? { stateWord: frame.stateWord } : {}),
    ...(frame.account === undefined ? {} : { account: frame.account }),
    ...(frame.quota === undefined ? {} : { quota: frame.quota }),
    ...(frame.forkOffered === undefined ? {} : { forkOffered: frame.forkOffered }),
  };
}

export function applyTurn(model: ChatModel, frame: HostFrame<"turn">): TurnChange | undefined {
  if (!showsChat(model, frame.chatId)) return undefined;
  const { session } = model;
  let readyChanged = false;
  if (typeof frame.ready === "boolean") {
    readyChanged = session.sessionReady !== frame.ready;
    session.crashed = !frame.ready;
    session.sessionReady = frame.ready;
  }
  const newTurn = session.turnPhase === "idle" && frame.phase !== "idle";
  // The host-owned identity is captured with the phase — the
  // next cancel action targets exactly this displayed turn.
  session.turnIdentity = frame.identity ?? null;
  adoptSendNow(session, frame);
  session.turnPhase = frame.phase;
  session.cancelling = frame.phase === "cancelRequested";
  return { readyChanged, newTurn };
}

function adoptSendNow(session: ChatSessionFacts, frame: { sendNowOffered?: boolean; sendNowDefault?: boolean }): void {
  if (typeof frame.sendNowOffered === "boolean") session.sendNowOffered = frame.sendNowOffered;
  if (typeof frame.sendNowDefault === "boolean") session.sendNowDefault = frame.sendNowDefault;
}

export function applySessionMeta(model: ChatModel, frame: HostFrame<"session-meta">): { optionsChanged: boolean } | undefined {
  if (!showsChat(model, frame.chatId)) return undefined;
  const { session, interactions } = model;
  if (typeof frame.bannerTitle === "string") session.bannerText = frame.bannerTitle;
  session.currentUsage = frame.usage;
  let optionsChanged = false;
  if (frame.sessionOptions !== undefined && frame.sessionOptions !== null) {
    session.sessionOptions = frame.sessionOptions;
    reconcilePendingPicks(session);
    optionsChanged = true;
  }
  if (frame.availableCommands !== undefined) session.availableCommands = frame.availableCommands;
  if (frame.autoApprove !== undefined) interactions.autoApprove = frame.autoApprove;
  return { optionsChanged };
}

/** Authoritative wins: a pending pick whose value the host now reports is
 * confirmed; other picks stay pending until their own push or an error. */
function reconcilePendingPicks(session: ChatSessionFacts): void {
  for (const configId of Object.keys(session.pendingPicks)) {
    const allowed = allowedValuesFor(session.sessionOptions, configId);
    // Stale pick: its option (or the picked value) vanished from the push.
    if (allowed === null || !allowed.values.includes(session.pendingPicks[configId]!)) {
      delete session.pendingPicks[configId];
      continue;
    }
    if (allowed.current !== undefined && allowed.current === session.pendingPicks[configId]) delete session.pendingPicks[configId];
  }
}

/** The values a configId may take in the latest host push (null when the
 * option no longer exists). */
function allowedValuesFor(options: SessionOptionsView | null, configId: string): { values: string[]; current?: string } | null {
  if (options?.source === "configOptions") {
    const option = options.options.find((o) => o.id === configId);
    return option === undefined ? null : { values: option.values.map((v) => v.value), current: option.currentValue };
  }
  if (options?.source === "modes" && configId === LEGACY_MODE_OPTION_ID) {
    return { values: options.available.map((m) => m.id), current: options.currentId ?? undefined };
  }
  return null;
}

/** The host state was never mutated, so dropping the optimistic picks restores
 * the authoritative view. */
export function applyOptionError(model: ChatModel, frame: HostFrame<"option-error">): boolean {
  if (!showsChat(model, frame.chatId)) return false;
  model.session.pendingPicks = {};
  return true;
}

/** The connection stopped being live: a pick whose answer was lost is not
 * pending any more. */
export function clearPendingPicks(model: ChatModel): void {
  model.session.pendingPicks = {};
}

export function applyLoadOverlay(model: ChatModel, frame: HostFrame<"load/overlay">): boolean {
  if (!showsChat(model, frame.chatId)) return false;
  model.session.loadOverlay = { up: frame.up === true, label: frame.label ?? "" };
  return true;
}

// --- Interactions ------------------------------------------------------------

export function applyInteractions(model: ChatModel, frame: HostFrame<"interactions">): boolean {
  if (!showsChat(model, frame.chatId)) return false;
  const { interactions } = model;
  interactions.partialForms = frame.partialForms ?? {};
  interactions.permissionPending = frame.interactions.filter((c): c is PendingPermissionCard => c.kind === "permission");
  interactions.permissionSettled = frame.settled ?? [];
  interactions.autoApprove = frame.autoApprove === true;
  interactions.settledElicitations = frame.settledElicitations ?? [];
  interactions.pendingElicitations = frame.interactions.filter((c): c is PendingElicitationCard => c.kind === "elicitation");
  return true;
}

export function applyUrlOpenResult(model: ChatModel, frame: HostFrame<"url-open-result">): boolean {
  if (!showsChat(model, frame.chatId)) return false;
  const { urlOpenFailures } = model.interactions;
  if (frame.ok) delete urlOpenFailures[frame.interactionId];
  else urlOpenFailures[frame.interactionId] = {
    reason: frame.reason ?? "opener failed",
    times: (urlOpenFailures[frame.interactionId]?.times ?? 0) + 1,
  };
  return true;
}

// --- Composer surroundings ---------------------------------------------------

export function applyAttachments(model: ChatModel, frame: HostFrame<"chat-attachments">): boolean {
  if (!showsChat(model, frame.chatId)) return false;
  model.compose.attachments = frame.attachments;
  model.compose.attachSupported = frame.supported;
  model.compose.imageUnsupported = frame.imageUnsupported === true;
  return true;
}

/** A host-refused handle stays visible and truthful: only displayed chips whose
 * id the host named change; a later `chat-attachments` push still replaces the
 * whole list. True when a chip changed. */
export function applyAttachmentsUnavailable(model: ChatModel, frame: HostFrame<"attachments-unavailable">): boolean {
  if (!showsChat(model, frame.chatId)) return false;
  const refused = new Set(frame.ids);
  let changed = false;
  model.compose.attachments = model.compose.attachments.map(chip => {
    if (!refused.has(chip.id) || chip.state === "unavailable") return chip;
    changed = true;
    return { ...chip, state: "unavailable", reason: frame.reason, pending: false };
  });
  return changed;
}

export function applyQueuedPrompts(model: ChatModel, frame: HostFrame<"queued-prompts">): boolean {
  if (!showsChat(model, frame.chatId)) return false;
  adoptSendNow(model.session, frame);
  model.compose.queuedPrompts = {
    count: frame.count,
    items: frame.items,
    ...(frame.lastDelta !== undefined ? { lastDelta: frame.lastDelta } : {}),
    ...(frame.paused === true ? { paused: true as const } : {}),
    ...(frame.limit !== undefined ? { limit: frame.limit } : {}),
    ...(frame.autoContinue !== undefined ? { autoContinue: frame.autoContinue } : {}),
    ...(frame.live === true ? { live: true as const } : {}),
  };
  return true;
}

// --- Recovery ----------------------------------------------------------------

/** `confirmOpened`: the context-loss confirmation was just armed. */
export function applyRecovery(model: ChatModel, frame: HostFrame<"recovery">): { confirmOpened: boolean } | undefined {
  if (!showsRoot(model, frame.chatId)) return undefined;
  const { recovery } = model;
  const wasConfirm = recovery.recoveryCard?.chatId === frame.chatId && recovery.recoveryCard.confirmNewSession === true;
  recovery.recoveryCard = frame.kind === "none" ? null : { ...frame };
  return { confirmOpened: frame.confirmNewSession === true && !wasConfirm };
}

/** An unarmed push withdraws; only an armed lease is ever stored. */
export function applyRestart(model: ChatModel, frame: HostFrame<"restart">): { armed: boolean } | undefined {
  if (!showsRoot(model, frame.chatId)) return undefined;
  const wasArmed = model.recovery.restartState?.chatId === frame.chatId;
  model.recovery.restartState = frame.confirmRestart === true ? { ...frame, confirmRestart: true } : null;
  return { armed: frame.confirmRestart === true && !wasArmed };
}

/** The host's dismissed fact is authoritative; healthy ends it. */
export function applyTurnHealth(model: ChatModel, frame: HostFrame<"turn-health">): boolean {
  if (!showsRoot(model, frame.chatId)) return false;
  model.recovery.stalledHealth = frame.health === null
    ? null
    : { chatId: frame.chatId, ...frame.health, dismissed: frame.dismissed === true };
  return true;
}
