// The chat application service. Owns start/open/submit/
// close operation state and the aggregate application effects (auth routing,
// session-gone prune, session metadata). Presentation stays in the panel:
// the service never consults webview visibility or view state — pane
// disposal does not cancel application intent; close does.

import type { AuthAccountView, BackgroundItemView } from "../wire/protocol.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { ChatAggregateDepsInput, LaunchAgentDefinitionResolution, OutEnvelope } from "../chat/chatTypes.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { ChatAuthHandle } from "../connection/authFlow.js";
import type { WorkingDirResult } from "../util/workingDir.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { TurnHealth } from "../host/turnWatchdog.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import type { SubmissionAcceptance } from "./submissionAcceptance.js";
import type { TurnIdentity, TurnState } from "../domain/turn.js";
import { createSubmissionFlow } from "./submissionFlow.js";
import { createUnsentWork, type UnsentWork } from "./unsentWork.js";
import type { UnsentStore } from "../chat/unsentStore.js";
import type {
  AcceptSubmission,
  SubmissionFlowDeps,
  SubmitPrompt,
} from "./submissionTypes.js";

/** Aggregate deps minus the seams presentation owns (emit / state / cards). */
export type HostAggregateDeps = Omit<
  ChatAggregateDepsInput,
  "emit" | "onStateChange"
>;

/** Presentation seams merged into every service-built aggregate. */
export type AggregateViewSeams = {
  emit(env: OutEnvelope): void;
  onStateChange(state: {
    lifecycle: LifecycleState;
    turn: TurnState;
    binding?: SessionBinding;
    /** The first-send session/new operation is in flight. */
    creatingSession: boolean;
    /** The live turn's captured-cancel identity. */
    turnIdentity: TurnIdentity;
    /** v2: the latest reported background work. */
    background?: readonly BackgroundItemView[];
    /** Host fact: Send now is offered (live v2 connection and busy for send). */
    sendNowOffered?: boolean;
    /** Host fact: the Send now control starts pressed (busy-send default). */
    sendNowDefault?: boolean;
    /** Host fact: the whole chat can be forked now. */
    forkOffered?: boolean;
    /** Host fact: the agent's account. */
    account?: AuthAccountView | null;
  }): void;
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
export type AuthFlowSink = {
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

/** An explicit refusal instead of a stale launch. */
export type ReconnectRefusal = "unknown-chat" | "missing-agent-definition" | "consent-required";

export class ReconnectRefusedError extends Error {
  constructor(
    readonly reason: ReconnectRefusal,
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

/**
 * Shared reconnect entry for hosts with a consent surface: the guarded
 * reconnect first; a `consent-required` refusal asks the host to show consent
 * for the current definition (`requestConsent` resolves true only after the
 * grant is durable) and, once granted, reconnects the SAME chat. Any other
 * refusal or failed retry is returned for the host's notice.
 */
export async function reconnectWithConsent(
  service: Pick<ChatService, "reconnect">,
  chatId: string,
  requestConsent: (entry: CatalogEntry) => Promise<boolean>,
): Promise<ReconnectConsentOutcome> {
  try {
    await service.reconnect(chatId);
    return { status: "reconnected" };
  } catch (error) {
    if (
      !(error instanceof ReconnectRefusedError) ||
      error.reason !== "consent-required" ||
      error.entry === undefined
    ) {
      return { status: "failed", error };
    }
    if (!(await requestConsent(error.entry))) return { status: "declined" };
    try {
      await service.reconnect(chatId);
      return { status: "reconnected" };
    } catch (retryError) {
      return { status: "failed", error: retryError };
    }
  }
}

export function createChatService(deps: ChatServiceDeps): ChatService {
  type Attachment = {
    id: number;
    presentation: {
    makeView(chatId: string, agentName: string, cwd: string): AggregateViewSeams;
    events: ChatServiceEvents;
    };
  };
  let attachment: Attachment | undefined;
  let attachmentSeq = 0;
  let counter = 0;
  const nextChatId = () => `chat-${Date.now().toString(36)}-${++counter}`;
  const flow = createSubmissionFlow(deps);
  const unsent = deps.unsent === undefined ? undefined : createUnsentWork({
    store: deps.unsent, registry: deps.registry, restoreRows: flow.restoreRows,
  });
  if (unsent !== undefined) {
    // For the service's lifetime, like the registry itself.
    deps.registry.onChatsChange(({ entries }) => unsent.chatsChanged(new Set(entries.map(entry => entry.chatId))));
  }

  /** Session-title metadata + activity ride the session-info seam. */
  function applyHistoryMeta(chatId: string): void {
    const meta = deps.registry.get(chatId);
    if (meta === undefined) return;
    const sessionId = meta.chat.state().sessionId;
    if (sessionId === undefined) return;
    const title = meta.chat.sessionTitle();
    if (title !== undefined) {
      deps.history?.onTitle(meta.agentName, meta.cwd, sessionId, title);
    }
    deps.history?.onActivity(meta.agentName, meta.cwd, sessionId);
  }

  /** The aggregate's establish() seam reads this live catalog answer. */
  function launchAgentDefinitionFor(agentName: string): LaunchAgentDefinitionResolution {
    const current = deps.catalog().find((entry) => entry.name === agentName);
    return current === undefined
      ? { kind: "missing", reason: `agent definition "${agentName}" is not in the current effective catalog` }
      : { kind: "available", agentDefinition: current.agentDefinition };
  }

  /**
   * A reconnect is a future launch. It resolves the
   * current effective agent definition and consent first; an absent agent definition or grant is
   * an explicit refusal and spawns nothing.
   */
  async function admitReconnect(chatId: string): Promise<ChatRegistryEntry> {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) {
      throw new ReconnectRefusedError("unknown-chat", `Reconnect refused: chat ${chatId} is no longer live.`);
    }
    const resolved = launchAgentDefinitionFor(entry.agentName);
    if (resolved.kind === "missing") {
      throw new ReconnectRefusedError(
        "missing-agent-definition",
        `Reconnect refused: ${resolved.reason}. Add or restore it in the agent management surface, then reconnect.`,
      );
    }
    if (!deps.consent.has(entry.agentName, resolved.agentDefinition)) {
      const current = deps.catalog().find((candidate) => candidate.name === entry.agentName);
      throw new ReconnectRefusedError(
        "consent-required",
        `Reconnect refused: the current agent definition for "${entry.agentName}" has not been consented. Launch it again to review the command and grant consent.`,
        current,
      );
    }
    // Never launch on a claimed-but-unwritten grant.
    if (deps.consent.flush !== undefined) await deps.consent.flush();
    return entry;
  }

  /** A refusal is logged here; the aggregate logs a failed launch or restore itself. */
  async function reconnectGuarded(chatId: string): Promise<void> {
    let entry: ChatRegistryEntry;
    try {
      entry = await admitReconnect(chatId);
    } catch (error) {
      deps.log.error(`chatService: reconnect refused for ${chatId}: ${String(error)}`);
      throw error;
    }
    deps.auth?.connectionReplaced?.(chatId);
    await entry.chat.reconnect();
  }

  /** What the sign-in flow drives for one chat; undefined once the chat is gone. */
  function authHandleFor(chatId: string): ChatAuthHandle | undefined {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return undefined;
    return {
      chatId,
      agentDefinition: entry.chat.agentDefinition(),
      cwd: entry.cwd,
      authMethods: entry.chat.authMethods(),
      applyAuthEvent: (event) => entry.chat.applyAuthEvent(event),
      // The flow owns attempt settlement and emits
      // authInitiated/authSucceeded/authFailed only for a live attempt.
      authenticate: (methodId) => entry.chat.authenticate(methodId),
      reconnect: () => reconnectGuarded(chatId),
      retryEstablishment: () => entry.chat.retryEstablishment(),
      retainedEstablishment: () => entry.chat.retainedEstablishment(),
      retainOnFailure: () => entry.chat.state().binding.state === "auth-required",
      close: () => deps.registry.close(chatId),
    };
  }

  function aggregateDeps(
    chatId: string,
    agentName: string,
    cwd: string,
  ): ChatAggregateDepsInput {
    const owner = attachment;
    if (owner === undefined) {
      throw new Error("chatService: presentation seams not attached");
    }
    const host = deps.createHostDeps(agentName, chatId);
    const view = owner.presentation.makeView(chatId, agentName, cwd);
    // The captured seams stay live only while THEIR attachment owns
    // the slot — detach (or replacement) silences them without touching the
    // host-side aggregate state.
    const live = () => attachment === owner;
    return {
      ...host,
      // Establish() sees the service's live catalog, never a snapshot.
      resolveLaunchAgentDefinition: () => launchAgentDefinitionFor(agentName),
      emit: (env) => {
        if (live()) view.emit(env);
      },
      onStateChange: (state) => {
        unsent?.stateChanged(chatId);
        if (live()) view.onStateChange(state);
      },
      onInteractionsChange: () => {
        if (live()) view.onInteractionsChange();
      },
      onQueuedChange: (projection) => {
        if (live()) view.onQueuedChange?.(projection);
      },
      onUnsentChange: () => unsent?.rowsChanged(chatId),
      beforeHandOver: (text) => unsent?.beforeHandOver(chatId, text),
      onQueuedItemEdited: (actionId, text) => flow.editQueuedItem(chatId, actionId, text),
      onQueuedDeliveryFailure: (failure) => {
        if (live()) view.onQueuedDeliveryFailure?.(failure);
      },
      onQueuedDeliverySettled: (settled) => flow.settleQueuedDelivery(chatId, agentName, settled),
      onQueuedItemDropped: (actionId) => flow.dropQueuedItem(chatId, actionId),
      onSubagentsChange: (change) => {
        if (live()) view.onSubagentsChange?.(change);
      },
      onChildOp: (env) => {
        if (live()) view.onChildOp?.(env);
      },
      // Aggregate-internal queued delivery bypasses
      // submitPrompt — record the first-prompt history effects here so a
      // queued-first-prompt chat still gets onSessionNew.
      onQueuedSent: (info) => {
        deps.history?.onPrompt?.(agentName, cwd, info.sessionId, info.text);
        if (info.firstPrompt) {
          deps.history?.onSessionNew(agentName, cwd, info.sessionId, info.text);
        } else {
          deps.history?.onActivity(agentName, cwd, info.sessionId);
        }
      },
      onQueuedDelivery: (info) => deps.history?.onActivity(agentName, cwd, info.sessionId),
      onSessionInfo: (info) => {
        // Host-side application effects run regardless of presentation
        // liveness (same policy as onRpcError/onSessionGone) — only the
        // forwarding to the (possibly replaced) view is detach-guarded.
        applyHistoryMeta(chatId);
        if (live()) {
          view.onSessionInfo(info);
        }
      },
      onTurnHealth: (health) => {
        if (live()) view.onTurnHealth?.(health);
      },
      onHealthDismissal: (dismissed) => {
        if (live()) view.onHealthDismissal?.(dismissed);
      },
      onOptionError: (configId, reason) => {
        if (live()) view.onOptionError?.(configId, reason);
      },
      // Auth-required RPC errors pin the AuthController flow.
      onRpcError: (error) => {
        const handle = authHandleFor(chatId);
        if (handle !== undefined) deps.auth?.notifyRpcError(handle, error);
      },
      relaunch: () => reconnectGuarded(chatId),
      onSignInOffer: () => {
        const handle = authHandleFor(chatId);
        if (handle !== undefined) deps.auth?.offer?.(handle);
      },
      onSignInOfferWithdrawn: () => deps.auth?.withdrawOffer?.(chatId),
      onSessionGone: (sessionId) => {
        unsent?.sessionGone(chatId); // before the forget, which drops the session's texts
        // Prune the local history entry for the exact triple.
        deps.history?.forget?.(agentName, cwd, sessionId);
      },
    };
  }

  async function startConversation(
    entry: CatalogEntry,
    opts?: { cwdDir?: string; guard?(): boolean },
  ): Promise<StartOutcome> {
    const cwd =
      opts?.cwdDir !== undefined ? { dir: opts.cwdDir } : await deps.resolveCwd();
    const current = deps.catalog().find((e) => e.name === entry.name);
    if (!current) return { status: "unknown-agent" };
    if (!deps.consent.has(current.name, current.agentDefinition)) {
      return { status: "consent-required", entry: current };
    }
    if ("aborted" in cwd) return { status: "cancelled" };
    // The caller's epoch guard decides whether this start is still the
    // newest flow — a newer host transition wins before anything registers.
    if (opts?.guard !== undefined && !opts.guard()) return { status: "stale" };
    const chatId = nextChatId();
    // Registration is synchronous; chatRegistered fires before any await so
    // the presenter can focus while establishment is still in flight.
    const registered = deps.registry.register({
      agentDefinition: current.agentDefinition,
      cwd: cwd.dir,
      chatId,
      agentName: current.name,
      deps: aggregateDeps(chatId, current.name, cwd.dir),
    });
    unsent?.opened(chatId);
    attachment?.presentation.events.chatRegistered(chatId, current.name, cwd.dir);
    try {
      await registered.chat.start();
      return { status: "started", chatId };
    } catch (error) {
      deps.log.error(`chatService: chat start failed: ${String(error)}`);
      unsent?.failed(chatId); // before the teardown empties the queue
      await registered.chat.dispose();
      await deps.registry.close(chatId);
      return { status: "failed", chatId, error };
    }
  }

  async function beginExistingOpen(
    entry: CatalogEntry,
    ref: SessionRef & { via: "load" | "resume" },
  ): Promise<ChatRegistryEntry> {
    const chatId = nextChatId();
    const registered = deps.registry.register({
      agentDefinition: entry.agentDefinition,
      cwd: ref.cwd,
      chatId,
      agentName: entry.name,
      deps: aggregateDeps(chatId, entry.name, ref.cwd),
    });
    unsent?.opened(chatId, ref.sessionId);
    // The opening caller owns these two hooks. They run beside the
    // project-wide events, and a throwing hook never changes the outcome.
    const notify = (hook: (() => void) | undefined): void => {
      try {
        hook?.();
      } catch (error) {
        // A throwing hook is deliberately contained so the open outcome is unchanged.
        deps.log.warn(`chatService: open hook failed: ${String(error)}`);
      }
    };
    notify(() => ref.onRegistered?.(chatId));
    attachment?.presentation.events.chatRegistered(chatId, entry.name, ref.cwd);
    attachment?.presentation.events.loadOverlay(chatId, true, ref.label);
    notify(() => ref.onOverlay?.(chatId, true));
    try {
      if (ref.via === "load") await registered.chat.loadExisting(ref.sessionId);
      else await registered.chat.resumeExisting(ref.sessionId);
      attachment?.presentation.events.loadOverlay(chatId, false);
      notify(() => ref.onOverlay?.(chatId, false));
      return deps.registry.get(chatId)!;
    } catch (error) {
      attachment?.presentation.events.loadOverlay(chatId, false);
      notify(() => ref.onOverlay?.(chatId, false));
      deps.log.debug(
        `chatService: session reopen failed for ${ref.sessionId}: ${String(error)}`,
      );
      const still = deps.registry.get(chatId);
      const binding = still?.chat.state().binding;
      if (
        still !== undefined &&
        still.chat.state().binding.state === "auth-required"
      ) {
        // Auth owns the failure — the tab and rolled-back transcript stay
        // inspectable; the auth card owns the retry.
        return still;
      }
      if (
        still !== undefined &&
        still.chat.state().lifecycle.phase === "ready"
      ) {
        // Failed after establish — rollback + error item already live on
        // the aggregate; the chat is retained, visibly failed.
        return still;
      }
      unsent?.failed(chatId);
      await registered.chat.dispose();
      await deps.registry.close(chatId);
      const reason =
        binding?.state === "failed-open" &&
        (binding.reason === "gone" || binding.reason === "unsupported")
          ? binding.reason
          : undefined;
      // Wrap instead of mutating a foreign error: a non-object throw keeps
      // its identity via `cause`, and serviceReason stays on this layer's
      // own error.
      throw Object.assign(new Error(String(error), { cause: error }), {
        serviceReason: reason,
      });
    }
  }

  async function openSession(ref: SessionRef): Promise<OpenSessionOutcome> {
    const live = deps.registry.findBySession(
      ref.agentName,
      ref.cwd,
      ref.sessionId,
    );
    if (live !== undefined) {
      // One tab, one process — even running or crashed (zero-RPC switch).
      return { status: "focused", chatId: live.chatId };
    }
    if (ref.via === "none") return { status: "unsupported" };
    const entry = deps.catalog().find((e) => e.name === ref.agentName);
    if (!entry) return { status: "unknown-agent" };
    if (!deps.consent.has(entry.name, entry.agentDefinition)) {
      return { status: "consent-required", entry };
    }
    try {
      const settled = await deps.registry.reserveBySession(
        ref.agentName,
        ref.cwd,
        ref.sessionId,
        () =>
          beginExistingOpen(entry, ref as SessionRef & { via: "load" | "resume" }),
      );
      // Retention is a domain fact, derived from the settled entry — the
      // auth card (auth-required binding) or a post-establish rollback
      // (ready with a failed-open binding) keep the chat inspectable.
      const state = settled.chat.state();
      if (state.binding?.state === "auth-required") {
        return {
          status: "kept",
          chatId: settled.chatId,
          reason: "authentication-required",
        };
      }
      if (
        state.lifecycle.phase === "ready" &&
        state.binding?.state === "failed-open"
      ) {
        return { status: "kept", chatId: settled.chatId, reason: "established" };
      }
      return { status: "opened", chatId: settled.chatId };
    } catch (error) {
      const reason = (error as { serviceReason?: "gone" | "unsupported" })
        .serviceReason;
      return { status: "failed", error, ...(reason !== undefined ? { reason } : {}) };
    }
  }



  async function forkConversation(
    chatId: string,
    { rowId, ...open }: Parameters<ChatService["forkConversation"]>[1],
  ): Promise<ForkConversationOutcome> {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return { status: "refused", reason: "this chat is no longer live" };
    const fork = await entry.chat.forkSession(rowId);
    if (!fork.ok) return { status: "refused", reason: fork.reason };
    const { agentName, cwd } = entry;
    // Recorded before it is opened: a failed open leaves a session the user can still find.
    deps.history?.onSessionNew(agentName, cwd, fork.sessionId, open.label);
    return {
      status: "forked",
      open: await openSession({ agentName, cwd, sessionId: fork.sessionId, via: "load", ...open }),
      ...(fork.promptText !== undefined ? { promptText: fork.promptText } : {}),
    };
  }

  async function closeConversation(
    chatId: string,
  ): Promise<CloseConversationOutcome> {
    if (deps.registry.get(chatId) === undefined) {
      return { status: "unknown-chat" };
    }
    // Chat close revokes the flow synchronously — a late
    // authenticate/establishment settlement is inert from here on.
    deps.auth?.retire(chatId);
    // Registry close cancels any in-flight establishment (the reservation
    // key is released identity-safely on settle — a retry may reserve again).
    await deps.registry.close(chatId);
    return { status: "closed", chatId };
  }

  async function cancelItem(
    chatId: string,
    toolRowId: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return { ok: false, reason: "unknown chat" };
    return entry.chat.cancelItem(toolRowId);
  }

  /** The local title applies at once and is persisted for the Agents tree; the
   * agent is asked to store it too. Once it did, the session title carries the
   * name and the local one is dropped, so a later rename on the agent's side shows. */
  function renameChat(chatId: string, title: string, titles: ChatTitles): void {
    const trimmed = title.trim();
    titles.setTitle(chatId, trimmed);
    const entry = deps.registry.get(chatId);
    if (entry === undefined || trimmed.length === 0) return;
    const sessionId = entry.chat.state().sessionId;
    if (sessionId !== undefined) deps.history?.onTitle(entry.agentName, entry.cwd, sessionId, trimmed);
    const persistPreSessionLocal = sessionId !== undefined
      ? undefined
      : (localTitle: string): void => {
          const establishedSessionId = entry.chat.state().sessionId;
          if (establishedSessionId === undefined || titles.titleOf(chatId) !== localTitle) return;
          deps.history?.onTitle(entry.agentName, entry.cwd, establishedSessionId, localTitle);
        };
    entry.chat.setSessionTitle(trimmed, (stored, publish) => {
      // Keep the local title up until the session title is published, so no
      // projection in between falls back to the old name.
      titles.setTitle(chatId, stored);
      publish();
      // A newer rename may already have replaced the local title.
      if (titles.titleOf(chatId) === stored) titles.setTitle(chatId, undefined);
    }, persistPreSessionLocal);
  }

  function pinChat(chatId: string, pinned: boolean): boolean {
    const entry = deps.registry.get(chatId);
    const sessionId = entry?.chat.state().sessionId;
    if (entry === undefined || sessionId === undefined || deps.history?.onPin === undefined) return false;
    deps.history.onPin(entry.agentName, entry.cwd, sessionId, pinned);
    return true;
  }

  return {
    attach(p) {
      const id = ++attachmentSeq;
      attachment = { id, presentation: p };
      return () => {
        // identity-safe: only the CURRENT attachment is detached
        if (attachment?.id === id) attachment = undefined;
      };
    },
    attachmentState() {
      return attachment === undefined ? "detached" : "attached";
    },
    aggregateDeps,
    startConversation,
    openSession,
    submitPrompt: flow.submitPrompt,
    reconnect: reconnectGuarded,
    acceptSubmission: flow.acceptSubmission,
    cancelItem,
    forkConversation,
    renameChat,
    pinChat,
    acceptance: () => flow.acceptance(),
    isQueuedSubmission: flow.isQueuedSubmission,
    noteDraft: (chatId, viewId, text) => unsent?.noteDraft(chatId, viewId, text),
    claimDraft: (chatId, display) => unsent?.claimDraft(chatId, display),
    closeConversation,
  };
}
