// Public types and outcomes of the chat application service. The service
// facade (chatService.ts) re-exports all of them for existing importers.

import type { CatalogEntry } from "../discovery/catalog.js";
import type { ReconnectRefusalReason } from "./launchAuthority.js";
import type { ChatAggregateDepsInput, ChatPublishedState, OutEnvelope } from "../chat/chatTypes.js";
import type { ChatAuthHandle } from "../connection/authFlow.js";
import type { TurnHealth } from "../host/turnWatchdog.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import type { SubmissionAcceptance } from "./submissionAcceptance.js";
import type { SubmissionFlowDeps, SubmitPrompt, AcceptSubmission } from "./submissionTypes.js";
import type { UnsentWork } from "./unsentWork.js";
import type { UnsentStore } from "../chat/unsentStore.js";
import type { WorkingDirResult } from "../util/workingDir.js";

/** Aggregate deps minus the seams presentation owns (emit / state / cards). */
export type HostAggregateDeps = Omit<
  ChatAggregateDepsInput,
  "emit" | "onStateChange"
>;

/** Presentation seams merged into every service-built aggregate. */
export type AggregateViewSeams = {
  emit(env: OutEnvelope): void;
  onStateChange(state: ChatPublishedState): void;
  onSessionInfo(info: { usage?: unknown; title?: string; updatedAt?: number; meta?: boolean }): void;
  onInteractionsChange(): void;
  /** The queued-prompt projection changed. */
  onQueuedChange?(projection: import("../chat/promptQueue.js").QueuedPromptProjection): void;
  /** A queued item was rejected whole — restore its draft and chips. */
  onQueuedDeliveryFailure?(failure: { text: string; attachments: readonly AttachmentDraft[]; reason: string }): void;
  /** A child-derived fact changed on the owning root (identifiers
   * only — the aggregate coalesces wire bursts per root+child). `bulk`
   * marks an explicit re-present. */
  onSubagentsChange?(change: { rootChatId: string; childId: string; bulk?: true }): void;
  /** A child timeline op with the child reducer's own rev. */
  onChildOp?(env: {
    rootChatId: string;
    childId: string;
    rev: number;
    op: import("../timeline/types.js").TimelineOp;
  }): void;
  /** Inactivity health change for the owning chat (watchdog). */
  onTurnHealth?(health: TurnHealth): void;
  /** The current stall was dismissed (true) or the episode ended (false). */
  onHealthDismissal?(dismissed: boolean): void;
  /** Send-time failure of a pre-session option pick. */
  onOptionError?(configId: string, reason: string): void;
};

/** Application events the presenter subscribes to. `chatRegistered` fires
 * synchronously at registration — before any await — so the panel keeps the
 * registration/focus ordering. */
export type ChatServiceEvents = {
  chatRegistered(chatId: string, agentName: string, cwd: string): void;
  loadOverlay(chatId: string, up: boolean, label?: string): void;
};

/** The submission fields (`registry`, `log`, `history` and the four
 * settlement callbacks) are declared once, in `SubmissionFlowDeps`. */
export type ChatServiceDeps = SubmissionFlowDeps & {
  catalog(): CatalogEntry[];
  consent: {
    has(name: string, launchTuple: CatalogEntry["agentDefinition"]): boolean;
    /** Await the durable write before a reconnect launches. Absent for
     * in-memory stores (nothing to settle). */
    flush?(): Promise<void>;
  };
  resolveCwd(): Promise<WorkingDirResult>;
  createHostDeps(agentName: string, chatId: string): HostAggregateDeps;
  auth?: AuthFlowSink;
  /** Drafts and queues that survive a restart. Absent = they do not. */
  unsent?: UnsentStore;
};

/** The RPC-error sink shared by the VSIX auth engine and the standalone per-chat flow. */
type AuthFlowSink = {
  notifyRpcError(handle: ChatAuthHandle, error: unknown): void;
  /** Show the sign-in card without a failed request; nothing starts by itself. */
  offer?(handle: ChatAuthHandle): void;
  /** Remove a card that `offer` raised and the user has not acted on. */
  withdrawOffer?(chatId: string): void;
  /** The chat's connection is about to be replaced (reconnect admitted). */
  connectionReplaced?(chatId: string): void;
  /** Synchronous revocation on chat close; never closes or settles anything. */
  retire(chatId: string): void;
};

export class ReconnectRefusedError extends Error {
  constructor(
    readonly reason: ReconnectRefusalReason,
    message: string,
    /** For `consent-required`: the current effective definition to consent to. */
    readonly entry?: CatalogEntry,
  ) {
    super(message);
    this.name = "ReconnectRefusedError";
  }
}

export type SessionRef = {
  agentName: string;
  cwd: string;
  sessionId: string;
  label?: string;
  via: "load" | "resume" | "none";
  /** Fired synchronously at registration for the caller that is
   * actually opening the session (never for a joined or focused caller). */
  onRegistered?(chatId: string): void;
  /** Mirrors every load-overlay transition to that same caller. */
  onOverlay?(chatId: string, up: boolean): void;
};

export type OpenSessionOutcome =
  | { status: "focused"; chatId: string }
  | { status: "unsupported" }
  | { status: "unknown-agent" }
  | { status: "consent-required"; entry: CatalogEntry }
  | { status: "opened"; chatId: string }
  | { status: "kept"; chatId: string; reason: "authentication-required" | "established" }
  | { status: "failed"; chatId?: string; error: unknown; reason?: "gone" | "unsupported" };

export type ForkConversationOutcome =
  /** No new session exists. */
  | { status: "refused"; reason: string }
  /** The session exists; `open` says how opening it as a chat went. */
  | { status: "forked"; open: OpenSessionOutcome; promptText?: string };

export type StartOutcome =
  | { status: "started"; chatId: string }
  | { status: "consent-required"; entry: CatalogEntry }
  | { status: "cancelled" }
  | { status: "unknown-agent" }
  | { status: "stale" }
  | { status: "failed"; chatId?: string; error: unknown };

export type CloseConversationOutcome =
  | { status: "closed"; chatId: string }
  | { status: "unknown-chat" };

/** The host's user-title store, which outranks the session title. */
export type ChatTitles = {
  titleOf(chatId: string): string | undefined;
  setTitle(chatId: string, title: string | undefined): void;
};

export type ChatService = {
  /** Wire the presentation seams; the coordinator (the single attachment)
   * attaches at construction. Returns an identity-owned disposer: detaching
   * releases ONLY this attachment — an older disposer can never detach its
   * replacement. */
  attach(presentation: {
    makeView(
      chatId: string,
      agentName: string,
      cwd: string,
    ): AggregateViewSeams;
    events: ChatServiceEvents;
  }): () => void;
  /** Explicit attachment state — no implicit "empty presentation" state. */
  attachmentState(): "attached" | "detached";
  /** Service-built aggregate deps: host deps + presentation seams + the
   * application effects (auth routing, gone prune, session metadata). */
  aggregateDeps(chatId: string, agentName: string, cwd: string): ChatAggregateDepsInput;
  startConversation(
    entry: CatalogEntry,
    opts?: { cwdDir?: string; guard?(): boolean },
  ): Promise<StartOutcome>;
  openSession(ref: SessionRef): Promise<OpenSessionOutcome>;
  /** Fork a live chat's session and open the copy as a chat of its own. */
  forkConversation(
    chatId: string,
    options: { rowId?: string; label: string } & Pick<SessionRef, "onRegistered" | "onOverlay">,
  ): Promise<ForkConversationOutcome>;
  submitPrompt: SubmitPrompt;
  /** The browser's only restart entry point. Delegates to
   * the guarded reconnect — current effective agent definition, existing consent, a
   * durable flush, then the aggregate's restore. Refusals spawn nothing. */
  reconnect(chatId: string): Promise<void>;
  /** Acceptance captured synchronously before any asynchronous delivery. */
  acceptSubmission: AcceptSubmission;
  /** v2: one advertised tool-call/terminal stop on the owning chat. */
  cancelItem(chatId: string, toolRowId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The one rename of both hosts. `titles` is the host's own title store. */
  renameChat(chatId: string, title: string, titles: ChatTitles): void;
  /** Keep a chat at the top; remembered for its session. False without one. */
  pinChat(chatId: string, pinned: boolean): boolean;
  /** The runtime-owned acceptance records (immutable captures). */
  acceptance(): SubmissionAcceptance;
  /** True while an accepted submission is still waiting in this chat's FIFO. */
  isQueuedSubmission(chatId: string, actionId: string): boolean;
  closeConversation(chatId: string): Promise<CloseConversationOutcome>;
} & Pick<UnsentWork, "noteDraft" | "claimDraft">;

export type ReconnectConsentOutcome =
  | { status: "reconnected" }
  | { status: "declined" }
  | { status: "failed"; error: unknown };
