import type { AgentRequestPort } from "../connection/agentRequestTypes.js";
import type { ChatPermissionRules } from "./permissionRules.js";
import type { ChildProcess } from "node:child_process";
import type { AgentRequestScope } from "../connection/agentRequestTypes.js";
import type { NormalizedUpdate, SessionUpdateParams } from "../protocol/normalized.js";
import type { AcpPeer } from "../protocol/peer.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { ProtocolVersionCache } from "../protocol/negotiate.js";
import type { NegotiatedProtocol } from "../domain/agentProtocol.js";
import type { AgentDefinition, SpawnedAgent } from "../connection/spawnTypes.js";
import type { AuthMethodView, InitializeResult } from "../connection/initializeTypes.js";
import type { SessionOptionsView, SlashCommandView } from "../domain/acpProjection.js";
import type { ConnectionIdentity } from "../domain/connectionIdentity.js";
import type { SessionMetaOp, TimelineItem, TimelineOp, UsageInfo, UserEchoAttachment } from "../timeline/types.js";
import type { PresentationPorts } from "../timeline/presentationScheduler.js";
import type { TitleResultHandler } from "./sessionTitle.js";
import type { RequestTracker } from "./requestTracker.js";
import type { AuthLifecycleEvent, LifecycleState } from "../connection/lifecycle.js";
import type { RetirementReason } from "../host/ownedRetirement.js";
import type { TurnHealth, TurnWatchdog } from "../host/turnWatchdog.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { Telemetry } from "../util/telemetry.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import type { PeerCapabilities } from "../connection/initializeTypes.js";
import type { QueuedPromptProjection, RestoredRow, UnsentRow } from "./promptQueue.js";
import type { Submission } from "./submission.js";
import type { SessionRouter } from "../subagents/router.js";
import type { ChildNode } from "../subagents/childNode.js";
import type { DiagnosticEntry, DiagnosticKind } from "../subagents/associations.js";
import {
  type DurableAutoApproveSetting,
} from "../subagents/interactions.js";
import type { CancelActivation } from "../subagents/cancellation.js";
import type { SubagentTreeView } from "../agentOverview/treeProjection.js";
import type { ChatMessagePort } from "../messages/chatPort.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import type { AnsweredElicitation, AnsweredPermission, PendingInteraction } from "../wire/interactionTypes.js";
import type { Log } from "../util/log.js";
import type { AuthAccountView, AutoContinue, BackgroundItemView, QuotaView } from "../wire/protocol.js";
import type { AuthStatus } from "../connection/authStatus.js";
import type { QuotaStatus } from "../connection/quotaStatus.js";
import type { turnEvent } from "./turnState.js";

export type OutEnvelope = { chatId: string; rev: number; op: TimelineOp };

/** The shared live-state view and emit helpers every extracted chat module
 * reads. Each module's ctx picks the members it uses; the aggregate supplies
 * them as closures over its own live state. */
export type ChatRuntime = {
  readonly chatId: string;
  readonly cwd: string;
  readonly deps: ChatAggregateDeps;
  owns(owner: GenerationOwner): boolean;
  isDisposed(): boolean;
  current(): GenerationOwner | undefined;
  lifecycle(): LifecycleState;
  turn(): TurnState;
  binding(): SessionBinding;
  restoreInFlight(): boolean;
  turnToken(): number;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  emitOp(op: TimelineOp | SessionMetaOp): void;
  emitHostRow(item: TimelineItem): void;
  nextRowId(prefix: string): string;
  redactAgentText(text: string): string;
  publishState(): void;
  drainPending(owner: GenerationOwner): void;
  applyTurn(owner: GenerationOwner, event: Parameters<typeof turnEvent>[1], outcome?: string): boolean;
  routeAuthError(owner: GenerationOwner, error: unknown): void;
};

/** The host facts carried alongside the lifecycle/turn/binding state.
 * Optional in the publication seam so hand-built hosts/tests may omit them;
 * the aggregate always supplies `background`, `sendNowOffered` and
 * `sendNowDefault`, and omits undefined `forkOffered`/`account`/`quota`. */
export type ChatStateFacts = {
  /** v2: the latest reported background work; empty = none/not reported. */
  background?: readonly BackgroundItemView[];
  /** Host fact: send-now is offered (live v2 connection and busy for send). */
  sendNowOffered?: boolean;
  /** Host fact: the Send now control starts pressed (busy-send default). */
  sendNowDefault?: boolean;
  /** Host fact: the whole chat can be forked now. */
  forkOffered?: boolean;
  /** Host fact: see `account()`. */
  account?: AuthAccountView | null;
  /** Host fact: the usage limits of the account. */
  quota?: QuotaView | null;
};

/** The aggregate's published state payload (`ChatAggregateDeps.onStateChange`). */
export type ChatPublishedState = {
  lifecycle: LifecycleState;
  turn: TurnState;
  binding?: SessionBinding;
  creatingSession: boolean;
  turnIdentity: TurnIdentity;
} & ChatStateFacts;

/** `ChatAggregate.state()`: the published facts plus the view-only fields
 * (`sessionId`, `lastActivityAt`), without `creatingSession`. */
export type ChatViewState = {
  lifecycle: LifecycleState;
  turn: TurnState;
  sessionId?: string;
  binding: SessionBinding;
  /** Newest of the agent's session `updatedAt` and this host's own
   * observed live activity. Absent when neither exists. */
  lastActivityAt?: number;
  /** v2: the latest reported background work, in the agent's order. */
  background: readonly BackgroundItemView[];
  /** Host fact: the Send now control is offered. */
  sendNowOffered: boolean;
  /** Host fact: the Send now control starts pressed. */
  sendNowDefault: boolean;
  /** Host fact: see `forkOffered()`. */
  forkOffered?: boolean;
  /** Host fact: see `account()`. */
  account?: AuthAccountView | null;
  /** Host fact: the usage limits of the account; null = nothing to show any more. */
  quota?: QuotaView | null;
  /** The captured-cancel identity of the live turn. */
  turnIdentity: TurnIdentity;
};
export type ChatConnection = { peer: AcpPeer; close(error?: Error): void };
export type ChatHooks = {
  /** Resolves root-or-announced-child from the request's
   * incoming session id at the registerAgentRequestHandlers choke point. */
  requestScope(incomingSessionId?: unknown): AgentRequestScope;
  onUpdate(params: SessionUpdateParams): void;
  /** An agent request with its card and its answer. A subagent's scope keys it by its owner. */
  openRequest: AgentRequestPort["openRequest"];
  /** Elicitation/complete notification (URL cards, opaque id). */
  completeElicitation?(elicitationId: string): void;
  /** `auth/status_update`: the connection's new authentication status. */
  authStatusUpdated?(status: unknown): void;
  /** `quota/status_update`. */
  quotaStatusUpdated?(status: unknown): void;
};

export type ChatAggregateDeps = {
  spawnAgent(agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
  /** Resolve the CURRENT effective agent definition for this chat's
   * agent. Consulted inside establish() only — the captured cwd stays fixed —
   * so a reconnect after an edit/removal never relaunches a stale agent definition.
   * Absent = the agent definition captured at construction. */
  resolveLaunchAgentDefinition?(): LaunchAgentDefinitionResolution;
  createConnection(
    child: ChildProcess,
    hooks: ChatHooks,
    identity: ConnectionIdentity,
    agentDefinition: AgentDefinition,
  ): ChatConnection;
  initialize(peer: AcpPeer, negotiated?: NegotiatedProtocol): Promise<InitializeResult>;
  isAuthIntent(error: unknown): boolean;
  /** Explicit auth-required code only (-32000) — the sole auth signal a failed prompt turn may act on. */
  isAuthRequired(error: unknown): boolean;
  onRpcError?(error: unknown): void;
  /** Reconnect through the host's launch checks (current definition, consent).
   * Absent = the chat reconnects by itself (hand-built hosts). */
  relaunch?(): Promise<void>;
  /** Show the sign-in card without a failed request: the agent reported that the user
   * is signed out, or the user asked to sign in. Never starts a method by itself. */
  onSignInOffer?(): void;
  /** The host's sign-in card also helps when the agent lists no method (web app). */
  signInWithoutMethods?: boolean;
  /** The agent reports that no sign-in is needed any more. */
  onSignInOfferWithdrawn?(): void;
  onGenerationRetire?(identity: ConnectionIdentity): void;
  /** Lifecycle events (connect/disconnect/error/spawn mechanism). */
  telemetry?: Telemetry;
  /** Per-chat session metadata crossed the reducer boundary
   * (usage_update / session_info_update) — stored on the aggregate, never a row. */
  onSessionInfo?(info: { usage?: UsageInfo; title?: string; updatedAt?: number; meta?: boolean }): void;
  /** A load/resume failed with isSessionGone — the caller
   * prunes the local history entry for this session id. */
  onSessionGone?(sessionId: string): void;
  /** A fresh options capture on session create/load/resume
   * — the caller refreshes the per-agent options cache. */
  onSessionOptions?(view: SessionOptionsView, spawnedFingerprint: string): void;
  /** The agent advertised its slash commands — the caller
   * refreshes the per-agent commands cache. */
  onCommands?(commands: SlashCommandView[]): void;
  /** Send-time failure of a pre-session option pick
    * (applied between session/new and session/prompt) — reports the reason
    * without aborting the turn. */
  onOptionError?(configId: string, reason: string): void;
  /** The pending-interaction card set changed (host state, not a row). */
  onInteractionsChange?(interactions: PendingInteraction[], answered: AnsweredPermission[]): void;
  /** Effective durable auto-approve policy, read at request
   * time; the layer names where an allow-all value came from. */
  autoApproveSetting?(): DurableAutoApproveSetting;
  /** The user's "always allow" rules for this chat's project and agent; absent = none. */
  permissionRules?: ChatPermissionRules;
  /** Host fact: the Send now control starts pressed (busy-send default is sendNow). */
  sendNowDefault?(): boolean;
  /** V8: this chat's agent name and the persisted negotiated-version cache.
   * Both absent = no negotiation cache (tests, hand-built hosts). */
  agentName?: string;
  protocolVersions?: ProtocolVersionCache;
  /** This connection's launch-secret redactor (built from the launched agent
   * definition). Every agent-authored text the aggregate puts into a row (stderr,
   * crash output, prompt-failure detail) passes through it. Absent = identity. */
  redact?(text: string): string;
  /** The wall clock (ms): debug durations and the times of scheduled messages.
   * Absent = `Date.now`. */
  now?(): number;
  /** Run once after `ms`; returns the cancel. Absent = `setTimeout`. */
  wakeAfter?(ms: number, run: () => void): () => void;
  /** Snapshot of the redactor for the process spawned most recently (called right after
   * `spawnAgent`), so a retired generation keeps redacting with ITS secrets after a
   * replacement process re-arms `redact`. Absent = `redact` is used live. */
  launchRedactor?(): (text: string) => string;
  /** The host's message port (messages refactor 4A): record rows raise a bar entry with
   * "Jump to", a crash raises the sticky recovery message, an agent `notice` update raises a
   * transient one. Absent = timeline rows only, exactly as before. */
  messages?: ChatMessagePort;
  log: Log;
  emit(envelope: OutEnvelope): void;
  onStateChange(state: ChatPublishedState): void;
  /** Per-chat inactivity watchdog factory — the composition root
   * injects clock/timer/policy; absent = no watchdog (pure observation is
   * optional and never operational). */
  createWatchdog?(inputs: { onHealthChange(health: TurnHealth): void }): TurnWatchdog;
  /** Health publication seam (the panel posts the current Chat's
   * health; read-only mirror available via the aggregate getter). */
  onTurnHealth?(health: TurnHealth): void;
  /** The user dismissed the current stall (true) or it ended (false). */
  onHealthDismissal?(dismissed: boolean): void;
  /** Presentation timing; absent = the event-loop port (setImmediate).
   * Tests inject a manual port so a queued presentation survives the SDK's
   * one-frame-per-task dispatch. */
  presentationPorts?: PresentationPorts;
  /** The queued-prompt projection changed (full-state push). */
  onQueuedChange?(projection: QueuedPromptProjection): void;
  /** What `unsentRows()` answers may have changed. */
  onUnsentChange?(): void;
  /** `text` is about to be handed to the agent. A promise is awaited first: the
   * host takes the text out of its saved unsent work, so that a crash can never
   * bring back a message the agent may already have. */
  beforeHandOver?(text: string): Promise<void> | undefined;
  /** A queued item goes on the wire — the service records the first-prompt
   * history effects aggregate-internal delivery would otherwise miss. */
  onQueuedSent?(delivery: { text: string; firstPrompt: boolean; sessionId: string }): void;
  /** A queued item was DELIVERED (on v1: its whole turn ended). */
  onQueuedDelivery?(delivery: { text: string; firstPrompt: boolean; sessionId: string }): void;
  /** A queued item was rejected whole (e.g. the frame budget) — hand
   * it back so presentation restores the consumed draft and chips. */
  onQueuedDeliveryFailure?(failure: { text: string; attachments: readonly AttachmentDraft[]; reason: string }): void;
  /** Child state changed (association patch or child
   * session/update application). Payload is host identifiers only — never
   * wire ops, never timeline items; the consumer re-reads node state.
   * `bulk` marks the explicit re-present transitions
   * (restore rollback, staging commit) — everything else is a facts diff. */
  onSubagentsChange?(change: { rootChatId: string; childId: string; bulk?: true }): void;
  /** A child timeline op — the child reducer's own rev,
   * never the root's rev space. Host identifiers only. */
  onChildOp?(env: { rootChatId: string; childId: string; rev: number; op: TimelineOp }): void;
  /** Serialized prompt-frame limit seam (tests inject a small limit). */
  maxPromptFrameBytes?: number;
};
/** Input deps: the two auth predicates default inside the aggregate. */
export type ChatAggregateDepsInput = Omit<ChatAggregateDeps, "isAuthIntent" | "isAuthRequired"> & {
  isAuthIntent?(error: unknown): boolean;
  isAuthRequired?(error: unknown): boolean;
};

export type ChatAggregateArgs = { agentDefinition: AgentDefinition; cwd: string; chatId: string; deps: ChatAggregateDepsInput };

/** The live agent definition answer for a (re)launch. `missing` never spawns. */
export type LaunchAgentDefinitionResolution =
  | { kind: "available"; agentDefinition: AgentDefinition }
  | { kind: "missing"; reason: string };
/** The captured cancel target — the displayed identity every
 * entrypoint echoes and the aggregate revalidates at effect time. */
type CapturedTurnTarget = { generation: number; turnToken: number };
/** V9: per-submission delivery facts for one `prompt()` call. */
export type PromptSendOptions = {
  /** v2 (D6c): the stored key of a retried submission. Absent = mint one. */
  idempotencyKey?: string;
  /** V9 Retry: a duplicate-key acceptance may start no work, so a turn this
   * prompt started optimistically settles once insertion is acknowledged. */
  settleAfterAcceptance?: boolean;
  /** The `session/prompt` request reached the wire (D6a "sent" queue row). */
  onSent?(): void;
  /** Per-delivery cancel signal; aborts on a held-prompt row cancel. */
  signal?: AbortSignal;
  /** The prompt came off the host queue. */
  origin?: "queued";
  /** The agent gets the prompt next; until here it still counts as unsent. */
  onHandOver?(): void;
};
export type ForkSessionOutcome =
  /** `promptText`: the prompt to edit and resend, for a fork before a prompt. */
  | { ok: true; sessionId: string; promptText?: string }
  | { ok: false; reason: string };
export type RewindSessionOutcome =
  /** `promptText`: the removed prompt, to edit and resend. */
  | { ok: true; promptText: string }
  | { ok: false; reason: string };
export type ChatAggregate = {
  start(): Promise<void>;
  /** Reopen an existing session with transcript replay. */
  loadExisting(sessionId: string): Promise<void>;
  /** Reopen without a transcript — empty timeline + notice. */
  resumeExisting(sessionId: string): Promise<void>;
  /** Abort an in-flight load/resume — identical rollback, no error item. */
  cancelLoad(): void;
  /** Prompt + attachments — blocks are built here only. */
  prompt(text: string, attachments?: readonly AttachmentDraft[], options?: PromptSendOptions): Promise<void>;
  /** Cancel the CAPTURED turn only — the expected identity is
   * revalidated against the live owning generation and turn token
   * immediately before the effect; false = stale/absent target, zero effects. */
  cancelTurn(expected: CapturedTurnTarget): Promise<boolean>;
  /** The current turn's explicit identity (never a fake-empty state). */
  turnIdentity(): TurnIdentity;
  /** v2: cancel ONE advertised tool call or display terminal, without
   *  touching the foreground turn. The advertised marker is re-read from the
   *  live entity state here; a withdrawn one is refused with a notice and
   *  nothing is sent. The item's own state changes only from agent updates. */
  cancelItem(toolRowId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Fork the session (`session/fork`): at the cursor a message row offers, or the
   * whole chat without a row. The new session is released on this connection, so the
   * caller can open it in a chat of its own. */
  forkSession(rowId?: string): Promise<ForkSessionOutcome>;
  /** Go back to before a prompt (`session/rewind`): running work stops, and the prompt
   * and everything after it leave the session for good. */
  rewindSession(rowId: string): Promise<RewindSessionOutcome>;
  /** Host fact: the whole chat can be forked now. Undefined while no connection of
   * this chat ever supported it. */
  forkOffered(): boolean | undefined;
  authenticate(methodId: string): Promise<void>;
  /** The agent's account on this connection; null = nothing to show now, undefined =
   * no connection of this chat ever reported or accepted anything. */
  account(): AuthAccountView | null | undefined;
  /** The user asked to sign in: show the card. */
  requestSignIn(): void;
  /** `logout`: ends the agent's authenticated state. */
  signOut(): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Close under a retirement reason — the registry passes "shutdown"
   * (skip the optional session/close, start the kill synchronously). */
  close(reason?: RetirementReason): Promise<void>;
  dispose(): Promise<void>;
  snapshot(): { rev: number; items: TimelineItem[] };
  /** Host-appended notice (e.g. prompt failure) — part of the snapshot, survives replay. */
  appendNotice(text: string, tone?: "error" | "warning"): void;
  /** A failed prompt as a record: a timeline row plus the bar entry. An error the agent
   * answered with gets a catalog headline and its own redacted text as detail; any other
   * failure keeps `prompt failed: <localDetail>`. */
  reportPromptFailure(error: unknown, localDetail: string): void;
  /** The connection's launch-secret redactor: a caller that puts agent-authored text
   * into a notice passes it through here first. Identity when the host has none.
   */
  redactText(text: string): string;
  /** Last usage_update reported for this chat (undefined = none yet). */
  latestUsage(): UsageInfo | undefined;
  /** The OWN connection's initialize record's prompt-
   * capability view for the composer attach offer — null before it settles
   * (never the capabilityCache). */
  promptCapabilities(): { image: boolean; audio: boolean; embeddedContext: boolean } | null;
  /** Session title from session_info_update (undefined = none reported). */
  sessionTitle(): string | undefined;
  /** Ask the agent to store the user's title (`session/set_title`). Waits for
   * the session when there is none yet; does nothing on an agent without the
   * capability. A refusal becomes a notice row. */
  setSessionTitle(title: string, onResult: TitleResultHandler): void;
  /** Available slash commands (undefined = none advertised yet). */
  availableCommands(): SlashCommandView[] | undefined;
  /** Canonical session options view (undefined = nothing captured yet). */
  sessionOptions(): SessionOptionsView | undefined;
  authMethods(): AuthMethodView[];
  /** Pending permission/elicitation cards (host-owned, keyed by interactionId). */
  pendingInteractions(): PendingInteraction[];
  /** Settled permission audit records (auto-picked + user-answered). */
  answeredPermissions(): AnsweredPermission[];
  /** Settled elicitation audit records (frozen cards). */
  answeredElicitations(): AnsweredElicitation[];
  /** Mark the URL elicitation complete; false = unknown/already-complete id. */
  completeElicitation(elicitationId: string): boolean;
  /** Answer a pending card through the tracker (exactly-once); false if not pending. */
  resolveInteraction(interactionId: string, result: unknown): boolean;
  /** Cancel ONE pending interaction through the owning
   * generation's tracker — a reachability failure of that single request,
   * never a sibling and never a teardown. Freezes a visible cancelled
   * audit card. */
  cancelInteraction(interactionId: string): boolean;
  /** Per-chat "Auto-approve in this chat" toggle (chat-lifetime only, never persisted). */
  setAutoApprove(enabled: boolean): void;
  autoApprove(): boolean;
  /** Serialized per-chat option RPC (session/set_config_option,
   * legacy session/set_mode for the modes picker). The authoritative response
   * replaces local state wholesale; a failure keeps the last authoritative
   * state (rollback) and reports the reason. */
  setOption(configId: string, value: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  agentDefinition(): AgentDefinition;
  /** The immutable identity of the CURRENT owning connection
   * generation (read-only; undefined before the first reserve). */
  connectionIdentity(): ConnectionIdentity | undefined;
  /** Read-only inactivity health of the current owning turn. */
  turnHealth(): TurnHealth;
  /** The current stall was dismissed by the user. */
  healthDismissed(): boolean;
  /** Dismiss the current stall; the expected identity is optional. */
  dismissHealth(expected?: { generation: number; turnToken: number }): "dismissed" | "no-stall" | "stale";
  applyAuthEvent(event: AuthLifecycleEvent): void;
  reconnect(): Promise<void>;
  /** The session binding rides the state seam for presentation. */
  state(): ChatViewState;
  /** True until a prompt is actually sent in a session this chat created
   * (an opened, resumed or forked session is never a first prompt). */
  firstPromptPending(): boolean;
  /** Enqueue into the chat-lifetime FIFO (host-owned,
   * unbounded, survives owner swaps). Returns the current projection.
   */
  enqueuePrompt(submission: Submission): QueuedPromptProjection;
  /** Enqueue one send-now next row waiting for the in-flight request. */
  enqueueNextPrompt(submission: Submission): QueuedPromptProjection;
  /** Remove one queued or next item by host id; the delivering row
   *  is cancelled instead when the agent advertises held-prompt cancel;
   *  false = unknown id. */
  removeQueued(id: string): boolean;
  /** Clear queued rows; `includeNext` also discards next rows (Discard/teardown). */
  clearQueued(includeNext?: boolean): void;
  /** Send a message at `sendAt` (epoch ms, the host's clock). The row blocks
   * nothing; when due it is sent, or queued while the chat is busy. */
  schedulePrompt(submission: Submission, sendAt: number): QueuedPromptProjection;
  /** New text or time for a scheduled row; false = no such row. */
  updateScheduled(id: string, change: { text?: string; sendAt?: number }): boolean;
  /** Send a waiting row now, past a paused queue; while the chat is busy it
   * takes the route of a Send now. A queued row only on v2, a scheduled one
   * always. False = no row that can be sent now. */
  sendWaiting(id: string): boolean;
  /** Take the offer to go on after a usage limit, at its own time or at
   * `sendAt`. False = no offer, or no time. */
  continueAfterLimit(sendAt?: number): boolean;
  /** Drop that offer; false = none. A held queue stays paused. */
  dismissLimit(): boolean;
  /** Go on after a usage limit without being asked; undefined = ask. Lives as
   * long as the chat. An offer that is open now is taken when it qualifies. */
  setAutoContinue(mode: AutoContinue | undefined): void;
  /** Put back the rows of an earlier run: the queue paused, scheduled rows held. */
  restoreUnsent(rows: readonly RestoredRow[]): void;
  /** Every message no agent was given yet; undefined once the chat is closed. */
  unsentRows(): UnsentRow[] | undefined;
  /** Clear a user-Stop pause; true when the queue was paused. */
  resumeQueue(): boolean;
  /** Full text lookup for one queued/handoff row (host-only text). */
  queuedPromptText(id: string): { found: true; text: string } | { found: false };
  /** The wire-safe projection (bounded previews only). */
  queuedProjection(): QueuedPromptProjection;
  /** Host truth for queue-vs-send routing — still connecting, turn busy,
   * the first-send operation in flight, or a non-empty FIFO/next rows. */
  busyForSend(): boolean;
  /** True while the operation slot is held (in-flight request / first send). */
  requestInFlight(): boolean;
  /** Host fact for the composer Send now control: live v2 connection and busy for send. */
  sendNowOffered(): boolean;
  /** Host fact for the composer Send now control's starting mode. */
  sendNowDefault(): boolean;
  /** V9: the live connection's negotiated version; undefined before one. */
  protocolVersion(): ProtocolVersion | undefined;
  /** Retry the RETAINED read-only establishment (auth-required
   * or retryable failed-open). Never replays a prompt. The sign-in core owns
   * the guard that makes the post-auth retry automatic only once. */
  retryEstablishment(): Promise<void>;
  /** The single retention predicate behind
   * `retryEstablishment` — true only when a read-only establishment intent
   * and its session id are both retained. Never replays a prompt. */
  retainedEstablishment(): boolean;
  /** Read-only child session nodes on the root connection (restricted
   * nodes; nothing user-selectable). */
  childNodes(): ChildNode[];
  /** Per-root diagnostic records (count + last message + kind; host
   * text only — never wire values). The child view renders these. */
  treeDiagnostics(): Partial<Record<DiagnosticKind, DiagnosticEntry>>;
  /** The host action entry point the
   * cancel button calls. Revalidates the full spec order fresh on
   * every activation, sends exactly one session/cancel for the child's
   * sessionId on the root connection, settles the child's pending requests
   * through the shared settle-once routine, and reports the outcome without
   * ever inventing one. */
  cancelChildWork(childId: string): CancelActivation;
  /** Read-only subagent tree view — per-parent
   * ordered child rows (deterministic plain data; never mutates). */
  subagentTree(): SubagentTreeView;
};

/** The generation-scoped owner record; exported for the subagent tree's ctx. */
export type GenerationOwner = {
  readonly identity: ConnectionIdentity;
  readonly tracker: RequestTracker;
  readonly cancellation: AbortController;
  retired: boolean;
  /** Launch-secret redactor of THIS generation's process (see `launchRedactor`). */
  redact?: (text: string) => string;
  process?: SpawnedAgent;
  /** The process ended with code 0 before initialize settled. */
  exitedEarly?: true;
  connection?: ChatConnection;
  sessionId?: string;
  pendingUpdates: SessionUpdateParams[];
  /** V9 (D6a): the v2 submission whose insertion has not been observed yet;
   * user-message updates are buffered here until the response names the id. */
  pendingEcho?: PendingV2Echo;
  /** Any foreground `state_update` arrived since this prompt began. */
  foregroundSeen: boolean;
  interactions: PendingInteraction[];
  answered: AnsweredPermission[];
  answeredElicitations: AnsweredElicitation[];
  operation?: { controller: AbortController };
  retirement?: Promise<void>;
  /** §2.4 record from THIS connection's initialize result — never inferred. */
  capabilities?: PeerCapabilities;
  /** The latest authentication status of this connection; a new one replaces it. */
  authStatus?: AuthStatus;
  /** The latest usage limits of the account; a new report replaces them. */
  quota?: QuotaStatus;
  /** The user signed out here, so the sign-in card is not offered unasked. */
  signedOutHere?: boolean;
  /** The generation-owned session routing table — created
   * with the owner and invalidated wholesale on generation swap. */
  router: SessionRouter;
};

/** V9 (D6a): the client-held echo of a v2 submission. The bubble is created
 * at insertion, never at send, so the submitted text waits here. */
export type PendingV2Echo = {
  text: string;
  /** Sent during an active turn: its insertion while idle reactivates the turn. */
  held?: true;
  attachments?: UserEchoAttachment[];
  /** User-message updates that arrived before the response named their id. */
  buffered: Array<{ messageId: string; update: NormalizedUpdate }>;
  /** First-seen ids in the buffer, oldest first (bounded). */
  bufferedIds: string[];
};
