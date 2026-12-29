// 8D2: the prompt delivery lifecycle and queue out of createChatAggregate.
// One factory owns the chat-lifetime FIFO, the in-flight delivery union and the
// settling attempt promise; the aggregate keeps turn/lifecycle/connection logic
// and supplies every non-delivery read through the typed ctx. Moved bodies are
// the pre-extraction text; only closure access became `ctx.*`. No module-scope
// mutable state anywhere in this family.

import { randomUUID } from "node:crypto";
import { RequestError, type ContentBlock } from "@agentclientprotocol/sdk/unstable";
import {
  AttachmentSendError,
  buildBlocks,
} from "../attachments/blockBuilder.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import {
  MAX_PROMPT_FRAME_BYTES,
  PROMPT_SESSION_ID_RESERVE_BYTES,
  PromptTooLargeError,
  promptFrameBytes,
} from "../attachments/promptBudget.js";
import type { ChatRuntime, GenerationOwner, PromptSendOptions } from "./chatTypes.js";
import type { DeliveryCancelHandle } from "./chatDeliveryState.js";
import type { ChatInteractions } from "./chatInteractions.js";
import type { SessionOptionsCache } from "./sessionOptionsCache.js";
import { chatDebug, chatLog, chatNow, describeBlocks, redactDetail } from "./chatDebug.js";
import { classifyPromptFailure, isUserCancellation, markPostRequest, markPromptFailureLogged, quotaExceededOf, type ReachedLimit } from "../util/errors.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { NormalizedUpdate } from "../protocol/normalized.js";
import type { QueuedPromptItem } from "./promptQueue.js";
import { createQueueDelivery, PromptCancelledError, PromptHeldError, type QueueDeliveryPublic } from "./queueDelivery.js";
import { establishmentError, type SessionBinding } from "../connection/sessionBinding.js";
import { SEND_GATE_RULES, sendBlockReason, type SendBlockReason } from "./sendGate.js";
import type { Submission } from "./submission.js";
import { type createTimelineReducer } from "../timeline/reducer.js";
import { errorMessage } from "../util/errorMessage.js";
import { USAGE_LIMIT_COPY } from "../presentation/usageLimit.js";
import type { RecordSpec } from "./agentMessages.js";

export class PromptAbandonedError extends Error {
  constructor() {
    super("the message was not sent: the chat was stopped before the agent received it");
    this.name = "PromptAbandonedError";
  }
}

/** Debug only: how far one submission got, and the host's refusal code. */
type PromptTrace = { sent: boolean; refusal?: string };


/** Every non-delivery aggregate fact the moved bodies read. Reassigned closure
 * variables are functions, so the call site reads the live value. */
export type PromptDeliveryCtx = Pick<
  ChatRuntime,
  | "chatId"
  | "cwd"
  | "deps"
  | "owns"
  | "isDisposed"
  | "current"
  | "lifecycle"
  | "turn"
  | "binding"
  | "protocolVersionOf"
  | "drainPending"
  | "applyTurn"
  | "emitOp"
  | "emitHostRow"
  | "nextRowId"
  | "routeAuthError"
> & {
  readonly reducer: Pick<ReturnType<typeof createTimelineReducer>, "boundary" | "echoUser" | "settleEcho" | "dropEcho" | "snapshot" | "rows">;
  /** `session/rewind` is under way: nothing may be sent until it ends. */
  rewinding(): boolean;
  setBinding(next: SessionBinding): void;
  setCreatingSession(next: boolean): void;
  /** True until a prompt is actually sent in a session this chat created. */
  firstPromptPending(): boolean;
  /** `session/new` succeeded; no prompt has gone out in the session yet. */
  markSessionCreated(): void;
  /** Mark that a prompt reached the wire handover. */
  markPromptSent(): void;
  nextQueueId(): string;
  readonly sessionOptionsCache: Pick<SessionOptionsCache, "initialConfigOptions" | "adoptNewSession">;
  observeActivity(): void;
  /** A failure as a record: the timeline row plus the bar entry (messages refactor 4A). */
  emitRecord(record: RecordSpec): void;
  /** The name of a limit the agent reached, when it reported its limits. */
  limitName(limit: ReachedLimit): string | undefined;
  /** The record for a failed prompt: classified for an agent answer, our own sentence otherwise. */
  promptFailureSpec(error: unknown, localDetail: string, protocol: ProtocolVersion | undefined): RecordSpec;
  /** Rows are gone: the cards after them move to the row before. */
  reanchor: ChatInteractions["reanchor"];
  settleV2Insertion(
    owner: GenerationOwner,
    echo: NonNullable<GenerationOwner["pendingEcho"]>,
    messageId: string | undefined,
  ): void;
  applyUpdate(owner: GenerationOwner, update: NormalizedUpdate): boolean;
  routePromptAuthError(owner: GenerationOwner, error: unknown): void;
  /** Host-lifecycle publication when the operation slot changes. */
  notifyStateChange(): void;
  /** Insertion observed on v2: an idle turn becomes active at that point. */
  noteV2Insertion(owner: GenerationOwner): void;
};

export type PromptDelivery = QueueDeliveryPublic & {
  prompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: PromptSendOptions,
  ): Promise<void>;
};

export function createPromptDelivery(ctx: PromptDeliveryCtx): PromptDelivery {
  // The delivery lifecycle — the handoff
  // row, its v1/v2 wire phase, the held-prompt cancel handle and the v2
  // draft-restore ledger are one union (src/chat/chatDeliveryState.ts).

  type PromptPeer = NonNullable<GenerationOwner["connection"]>["peer"];

  /** Prompt phase 1: capability-gated block construction. Throws; never settles the operation slot. */
  function buildPromptBlocks(owner: GenerationOwner, text: string, attachments: readonly AttachmentDraft[]): ContentBlock[] {
    const built = buildBlocks({
      text,
      attachments,
      // Only THIS connection's initialize record gates embedding
      // and image blocks.
      capabilities: {
        embeddedContext: owner.capabilities?.promptEmbeddedContext === true,
        promptImage: owner.capabilities?.promptImage === true,
        promptAudio: owner.capabilities?.promptAudio === true,
      },
    });
    const failures: { attachmentId: string; name: string; reason: string }[] = [];
    for (const outcome of built.outcomes) {
      if (outcome.status !== "failed") continue;
      const draft = attachments.find((a) => a.id === outcome.attachmentId);
      failures.push({ attachmentId: outcome.attachmentId, name: draft?.name ?? outcome.attachmentId, reason: outcome.reason });
    }
    if (failures.length > 0) throw new AttachmentSendError(failures);
    return built.blocks;
  }

  /** Prompt phase 2: frame budget, lazy session/new and the exact re-measure. Throws; never settles the slot. */
  async function ensurePromptSession(
    owner: GenerationOwner,
    peer: PromptPeer,
    op: { controller: AbortController },
    payload: ContentBlock[],
    abandonIfSuperseded: () => void,
  ): Promise<void> {
    const frameLimit = ctx.deps.maxPromptFrameBytes ?? MAX_PROMPT_FRAME_BYTES;
    // Provisional gate: the id is unknown until session/new, so reserve
    // room for it here (re-measured once the id exists).
    const frameBytes = promptFrameBytes(owner.sessionId ?? "", payload)
      + (owner.sessionId === undefined ? PROMPT_SESSION_ID_RESERVE_BYTES : 0);
    if (frameBytes > frameLimit) {
      throw new PromptTooLargeError(frameBytes);
    }
    if (owner.sessionId === undefined) {
      ctx.setCreatingSession(true); // §6.2: the operation starts — before the prompt, before any turn event
      const newSessionStartedAt = chatNow(ctx.deps);
      try {
        // Only such an agent takes the picks in session/new; every other agent
        // gets each pick as its own request, in pick order.
        const takesInitialOptions = owner.capabilities?.sessionOptions === true;
        const initialConfigOptions = takesInitialOptions ? ctx.sessionOptionsCache.initialConfigOptions() : [];
        const session = await peer.newSession({
          cwd: ctx.cwd,
          signal: op.controller.signal,
          ...(initialConfigOptions.length > 0 ? { configOptions: initialConfigOptions } : {}),
        });
        ctx.setCreatingSession(false);
        abandonIfSuperseded();
        owner.sessionId = session.sessionId;
        ctx.markSessionCreated();
        ctx.setBinding({ state: "established", sessionId: session.sessionId, intent: { kind: "first-send" } });
        chatLog(ctx.deps, owner.identity, "info", `session ready (mode=new, sessionId=${session.sessionId}) in ${chatNow(ctx.deps) - newSessionStartedAt}ms`);
        // v2: a setup response replaces lists from updates that arrived
        // before it, so buffered frames apply first and the response wins.
        if (ctx.protocolVersionOf(owner) === 2) ctx.drainPending(owner);
        const adoption = ctx.sessionOptionsCache.adoptNewSession(owner, session, {
          takesInitialOptions,
          signal: op.controller.signal,
          abandonIfSuperseded,
          drainPending: () => ctx.drainPending(owner),
        });
        if (adoption !== undefined) await adoption;
      } catch (error) {
        ctx.setCreatingSession(false);
        chatDebug(
          ctx.deps,
          owner.identity,
          `session/new ${ctx.owns(owner) && owner.operation === op ? "failed" : "abandoned (generation retired or superseded)"} (${error instanceof Error ? error.name : typeof error}) after ${chatNow(ctx.deps) - newSessionStartedAt}ms`,
        );
        abandonIfSuperseded();
        owner.operation = undefined; owner.pendingUpdates = [];
        // A failed first-send without a session id is
        // "Session creation failed" — failed-open with the first-send
        // intent retained for presentation, not a generic Open failure.
        const cancelled = op.controller.signal.aborted || isUserCancellation(error);
        ctx.setBinding({ state: "failed-open", reason: cancelled ? "cancelled" : "error", intent: { kind: "first-send" } });
        ctx.routeAuthError(owner, error);
        throw error;
      }
    }
    abandonIfSuperseded();
    // The agent-minted session id is unbounded; re-measure the exact
    // frame immediately before the wire so the reserve cannot be bypassed.
    if (owner.sessionId !== undefined) {
      const exactBytes = promptFrameBytes(owner.sessionId, payload);
      if (exactBytes > frameLimit) throw new PromptTooLargeError(exactBytes);
    }
  }

  /** Prompt phase 3: the client-owned echo row (v1 host row, v2 pending echo). */
  function echoSentPrompt(
    owner: GenerationOwner,
    text: string,
    attachments: readonly AttachmentDraft[] | undefined,
    v2: boolean,
    held: boolean,
  ): void {
    // Live user rows are client-owned — agents replay
    // user_message_chunk only on session load, so the sent prompt is
    // echoed as a host row (survives snapshot replay); a live agent echo
    // claims the row instead of duplicating it.
    const echoAttachments = (attachments ?? []).map((a) => ({
      name: a.name,
      kind: a.kind,
      // Image bytes ride the echo, so the reducer can build a checked inline
      // preview; other kinds stay label-only.
      ...(a.kind === "image"
        ? { image: { data: Buffer.from(a.bytes).toString("base64"), mimeType: a.mimeType ?? "" } }
        : {}),
    }));
    if (v2) {
      // V9 (D6a): the bubble appears at insertion, never at send. Keep the
      // submitted text here until the response (or its buffered early
      // update) proves the agent inserted it.
      owner.pendingEcho = {
        text,
        ...(held ? { held: true as const } : {}),
        ...(echoAttachments.length > 0 ? { attachments: echoAttachments } : {}),
        buffered: [],
        bufferedIds: [],
      };
    } else {
      ctx.emitOp(ctx.reducer.echoUser(text, echoAttachments));
    }
  }

  /** Prompt phase 4: one submission on the wire. */
  type SentPrompt = {
    readonly owner: GenerationOwner;
    readonly peer: PromptPeer;
    readonly payload: ContentBlock[];
    readonly message: { text: string; attachments?: readonly AttachmentDraft[] };
    readonly signal: AbortSignal;
    readonly options: PromptSendOptions | undefined;
    /** This prompt took the turn from idle; only v2 can send into a running one. */
    readonly startedTurn: boolean;
    ownsOperation(): boolean;
  };

  /** The prompt failed for good: sign-in handling and one log line. False: the
   * chat was replaced meanwhile, so nobody hears of it. */
  function reportFailure({ owner, ownsOperation }: SentPrompt, error: unknown, cancelled: boolean): boolean {
    ctx.routePromptAuthError(owner, error);
    if (!ownsOperation()) return false;
    const failureText = redactDetail(ctx.deps.redact, String(error));
    if (cancelled) {
      ctx.deps.log.debug(`chatAggregate: prompt cancelled: ${failureText}`);
    } else {
      ctx.deps.log.error(`chatAggregate: prompt failed: ${failureText}`);
      markPromptFailureLogged(error); // the direct-send caller does not log it again
    }
    return true;
  }

  /** The agent never got the prompt: its row goes, and cards after it move up. */
  function withdrawEcho(owner: GenerationOwner): void {
    const items = ctx.reducer.snapshot();
    const drop = ctx.reducer.dropEcho();
    if (!drop || drop.kind !== "remove") return;
    const index = items.findIndex(item => item.id === drop.id);
    ctx.emitOp(drop);
    ctx.reanchor(owner, new Set([drop.id]), index > 0 ? items[index - 1]!.id : null, "keep");
  }

  /** Note a usage limit on the queue when the error reached one. */
  function noteQuotaIfReached(reached: ReachedLimit | undefined, message: Submission): void {
    if (reached !== undefined) queueDelivery.noteUsageLimit(reached, message);
  }

  /** The shared failure tail of both protocols. v1 withdraws a definite-failed
   * echo and replays nothing; v2 replays the buffered updates that were not
   * the rejected message and rolls back only the turn it started. */
  function settlePromptFailure(
    sent: SentPrompt,
    error: unknown,
    { version, startedOutput }: { version: 1 | 2; startedOutput?: boolean },
  ): void {
    const { owner, startedTurn, ownsOperation } = sent;
    if (version === 1) {
      if (!ownsOperation()) return;
      // Mark the original error before deciding what the echo row means.
      markPostRequest(error);
      const quota = quotaExceededOf(error);
      if (quota !== undefined) {
        // One answer for the whole turn: the agent took the message and stopped
        // at the limit. Without any output the work never began, so the same
        // message goes again; after output only a "continue" is safe.
        ctx.reducer.settleEcho();
        ctx.applyTurn(owner, { type: "promptResponse" }, "usage-limit");
        if (!ownsOperation()) return;
        ctx.emitRecord(ctx.promptFailureSpec(error, "", 1));
        noteQuotaIfReached(quota, startedOutput === true ? { text: USAGE_LIMIT_COPY.continueText } : sent.message);
        return;
      }
      const { outcome } = classifyPromptFailure(error);
      // Only a definite failure withdraws the row. Any other prompt may have
      // run, so the row stays as the record of what was sent.
      if (outcome === "failed") withdrawEcho(owner);
      else ctx.reducer.settleEcho();
      if (outcome === "cancelled") {
        ctx.applyTurn(owner, { type: "promptResponse", stopReason: "cancelled" });
        return;
      }
      ctx.applyTurn(owner, { type: "promptResponse" }, "failed");
      if (reportFailure(sent, error, false)) throw error;
      return;
    }
    markPostRequest(error);
    // An answer after retirement still says whether the message was inserted
    // (`-32800` = never), and a lost one is uncertain: the caller settles it.
    if (!ownsOperation()) throw error;
    const cancelled = classifyPromptFailure(error).outcome === "cancelled";
    // An error answer means the message was not inserted, and its bubble never
    // existed. The buffered updates are then about other messages and still
    // apply; with no answer they may be this one's own and go with it.
    const buffered = error instanceof RequestError ? owner.pendingEcho?.buffered ?? [] : [];
    owner.pendingEcho = undefined;
    for (const entry of buffered) ctx.applyUpdate(owner, entry.update);
    // A turn this prompt took from idle goes back only if the agent never
    // reported work of its own.
    if (startedTurn && !owner.foregroundSeen && ctx.turn().phase !== "idle") {
      ctx.applyTurn(
        owner,
        { type: "promptResponse", ...(cancelled ? { stopReason: "cancelled" } : {}) },
        cancelled ? "cancelled" : "failed",
      );
    }
    // Not inserted: the same message goes again.
    const quota = quotaExceededOf(error);
    if (ownsOperation()) noteQuotaIfReached(quota, sent.message);
    if (reportFailure(sent, error, cancelled)) throw error;
  }

  /** v1: the answer to `session/prompt` is the end of the turn. */
  async function settleV1(sent: SentPrompt): Promise<void> {
    const { owner, ownsOperation } = sent;
    const lastRow = (): string | undefined => ctx.reducer.rows().at(-1)?.id;
    const rowSent = lastRow();
    try {
      const response = await sent.peer.prompt({ sessionId: owner.sessionId!, prompt: sent.payload, signal: sent.signal });
      if (!ownsOperation()) return;
      // The turn settled: no later user chunk may claim the echo.
      ctx.reducer.settleEcho();
      ctx.applyTurn(owner, { type: "promptResponse", ...(response.completion === "response" ? { stopReason: response.stopReason } : {}) });
    } catch (error) {
      settlePromptFailure(sent, error, { version: 1, startedOutput: lastRow() !== rowSent });
    } finally {
      if (ownsOperation()) ctx.reducer.boundary();
    }
  }

  /** v2: the answer says that the message was inserted, or that it never was.
   * The turn runs on until the agent reports that it is idle. */
  async function settleV2(sent: SentPrompt): Promise<void> {
    const { owner, options, startedTurn, ownsOperation } = sent;
    try {
      const response = await sent.peer.prompt({
        sessionId: owner.sessionId!,
        prompt: sent.payload,
        signal: sent.signal,
        // One fresh key per submission; a retry passes the stored one.
        idempotencyKey: options?.idempotencyKey ?? randomUUID(),
      });
      if (!ownsOperation()) return;
      if (!startedTurn) ctx.noteV2Insertion(owner);
      // The bubble is created now and bound to the agent's message id.
      if (owner.pendingEcho !== undefined) {
        ctx.settleV2Insertion(owner, owner.pendingEcho, response.completion === "state" ? response.accepted.messageId : undefined);
      }
      // A repeated idempotency key may be answered with the original id and no
      // new work; no idle update follows.
      if (options?.settleAfterAcceptance === true && startedTurn && !owner.foregroundSeen && ctx.turn().phase !== "idle") {
        ctx.applyTurn(owner, { type: "promptResponse" });
      }
    } catch (error) {
      settlePromptFailure(sent, error, { version: 2 });
    } finally {
      // The running turn goes on, and its end closes what is open.
      if (ownsOperation() && ctx.turn().phase === "idle") ctx.reducer.boundary();
    }
  }

  function prompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: PromptSendOptions,
  ): Promise<void> {
    if (options?.origin !== "queued") queueDelivery.noteTurnDone(); // the user is here
    const ident = ctx.current()?.identity ?? { chatId: ctx.chatId };
    chatDebug(ctx.deps, ident, `prompt submitted (attachments=${attachments?.length ?? 0}, delivery=${options?.origin === "queued" ? "queued" : "direct"})`);
    const trace: PromptTrace = { sent: false };
    const result = promptInner(text, attachments, options, trace);
    // Side branch: the caller still awaits the original promise unchanged.
    void result.catch((error: unknown) => {
      if (trace.sent) return;
      chatDebug(ctx.deps, ident, `prompt not sent (reason=${trace.refusal ?? (error instanceof Error ? error.name : typeof error)})`);
    });
    return result;
  }

  /** Map a gate refusal to the exact error and debug trace the direct send keeps. */
  function promptRefusal(reason: SendBlockReason, trace: PromptTrace, binding: SessionBinding): Error {
    switch (reason) {
      case "crashed":
        trace.refusal = "chat-crashed";
        return new PromptHeldError("chat is not ready");
      case "not-started":
        trace.refusal = "chat-disposed-or-not-started";
        return new PromptHeldError("chat disposed or not started");
      case "binding": {
        trace.refusal = `session-${binding.state}`;
        const blocked = establishmentError(binding);
        return blocked === undefined ? new PromptHeldError("chat is not ready") : new Error(blocked);
      }
      case "not-ready":
        trace.refusal = `chat-${ctx.lifecycle().phase}`;
        return new PromptHeldError("chat is not ready");
      case "turn-busy":
        trace.refusal = "turn-in-progress";
        return new PromptHeldError("a turn is already in progress");
      case "operation":
        trace.refusal = "send-in-progress";
        return new PromptHeldError("a first send is already in progress");
      case "rewind":
        trace.refusal = "rewind-in-progress";
        return new Error("the chat is going back to an earlier message");
    }
  }

  async function promptInner(
    text: string,
    attachments: readonly AttachmentDraft[] | undefined,
    options: PromptSendOptions | undefined,
    trace: PromptTrace,
  ): Promise<void> {
    const owner = ctx.current();
    const binding = ctx.binding();
    // Only a provisional binding may lazy-create; a failed open or pending
    // restoration blocks with explicit recovery, even when the lifecycle alone
    // would still read "ready"-ish. An auth-required binding blocks too — its
    // session id stays intentionally bound for the retained-intent retry.
    // A v2 agent must not reject a prompt only because work is active; the
    // client drops its own mid-turn gate, v1 stays frozen (SEND_GATE_RULES.prompt).
    const reason = sendBlockReason({
      owner,
      owns: owner !== undefined && ctx.owns(owner),
      state: ctx.lifecycle().phase,
      binding,
      turn: ctx.turn().phase,
      operation: owner?.operation,
      rewinding: ctx.rewinding(),
      disposed: ctx.isDisposed(),
    }, SEND_GATE_RULES.prompt);
    if (reason !== undefined) throw promptRefusal(reason, trace, binding);
    if (owner === undefined) throw new PromptHeldError("chat disposed or not started");
    const peer = owner.connection!.peer;
    const v2 = peer.protocolVersion === 2;
    const op = { controller: new AbortController() }; owner.operation = op;
    const ownsOperation = () => ctx.owns(owner) && owner.operation === op;
    // Per-delivery cancel: only the session/prompt request sees this signal;
    // session/new and option RPCs keep the operation signal.
    const deliverySignal = options?.signal;
    let promptSignal = deliverySignal !== undefined
      ? AbortSignal.any([op.controller.signal, deliverySignal])
      : op.controller.signal;
    // A direct v2 send during an active turn is a send-now: it gets the
    // handoff row (and held-prompt Cancel when advertised) until insertion.
    let directHandoff: QueuedPromptItem | undefined;
    // Until session/prompt is issued, a stop/close/reconnect means the agent
    // never received the message: throw, so no caller can record it as sent.
    const abandonIfSuperseded = (): void => {
      if (!ownsOperation()) throw new PromptAbandonedError();
    };
    let startedTurn = false;
    // Creating the session can take a while: until the hand-over the message
    // still counts as unsent. A queued one is tracked by its delivery.
    const unsent = options?.origin !== "queued" && owner.sessionId === undefined
      ? { text, attachments: attachments ?? [] }
      : undefined;
    if (unsent !== undefined) queueDelivery.noteUnsent(unsent);
    try {
      // A cancel that arrived before the outer body started never reaches the wire.
      if (promptSignal.aborted) throw new PromptCancelledError();
      // The ONLY block-construction site, before any frame exists. A failed
      // attachment aborts the whole turn (atomic: no partial frame, no
      // replay); the UI retains the draft.
      let blocks: ContentBlock[] | undefined;
      if (attachments !== undefined && attachments.length > 0) {
        blocks = buildPromptBlocks(owner, text, attachments);
      }
      // Exact serialized-frame budget — after block construction,
      // before session/new or session/prompt, so a rejected prompt leaves
      // no session and no wire frame behind.
      abandonIfSuperseded();
      const payload: ContentBlock[] = blocks ?? [{ type: "text", text }];
      await ensurePromptSession(owner, peer, op, payload, abandonIfSuperseded);
      if (promptSignal.aborted) throw new PromptCancelledError();
      if (unsent !== undefined) queueDelivery.settleUnsent(unsent);
      options?.onHandOver?.();
      const taken = ctx.deps.beforeHandOver?.(text);
      if (taken !== undefined) {
        await taken;
        abandonIfSuperseded();
      }
      ctx.observeActivity();
      startedTurn = ctx.turn().phase === "idle";
      if (v2 && options?.origin !== "queued" && !startedTurn) {
        const item: QueuedPromptItem = {
          id: ctx.nextQueueId(),
          text,
          attachments: attachments !== undefined ? [...attachments] : [],
        };
        directHandoff = item;
        let cancelHandle: DeliveryCancelHandle | undefined;
        if (queueDelivery.heldPromptCancelOf(owner)) {
          const cancelController = new AbortController();
          cancelHandle = { id: item.id, cancel: () => { cancelController.abort(); } };
          promptSignal = deliverySignal !== undefined
            ? AbortSignal.any([op.controller.signal, deliverySignal, cancelController.signal])
            : AbortSignal.any([op.controller.signal, cancelController.signal]);
        }
        queueDelivery.beginDirectHandoff(item, cancelHandle);
      }
      // A cancel before the wire must never send this prompt.
      if (promptSignal.aborted) throw new PromptCancelledError();
      abandonIfSuperseded();
      owner.foregroundSeen = false;
      ctx.applyTurn(owner, { type: "promptSent" });
      abandonIfSuperseded(); // a listener of that transition may have replaced this chat
      // A message into a running turn does not end what the agent is doing.
      if (startedTurn) ctx.reducer.boundary();
      echoSentPrompt(owner, text, attachments, v2, v2 && !startedTurn);
      if (directHandoff !== undefined) {
        const handoff = directHandoff;
        queueDelivery.markDirectSent(handoff);
      }
      ctx.markPromptSent();
      try { options?.onSent?.(); } catch (error) { ctx.deps.log.warn(`chatAggregate: prompt sent callback failed: ${errorMessage(error)}`); }
      chatDebug(
        ctx.deps,
        owner.identity,
        `prompt sent (${describeBlocks(payload)}, delivery=${options?.origin === "queued" ? "queued" : "direct"}, held=${v2 && !startedTurn}, protocol=v${v2 ? 2 : 1})`,
      );
      trace.sent = true;
      const sent: SentPrompt = {
        owner, peer, payload, message: { text, ...(attachments !== undefined ? { attachments } : {}) },
        signal: promptSignal, options, startedTurn, ownsOperation,
      };
      await (v2 ? settleV2(sent) : settleV1(sent));
    } finally {
      // V9: a pending echo never outlives its submission's operation.
      if (owner.pendingEcho !== undefined) owner.pendingEcho = undefined;
      if (unsent !== undefined) queueDelivery.settleUnsent(unsent);
      if (directHandoff !== undefined) {
        const handoff = directHandoff;
        queueDelivery.clearDirectHandoff(handoff);
        directHandoff = undefined;
      }
      if (owner.operation === op) {
        owner.operation = undefined;
        // Only an idle v2 chat's offer flips on the operation slot clearing
        // (queue/next rows and turn changes publish through their own frames).
        if (ctx.protocolVersionOf(owner) === 2 && ctx.turn().phase === "idle" && queueDelivery.waitingCount() === 0) {
          ctx.notifyStateChange();
        }
      }
      // Armed AFTER the slot clears, on EVERY settle
      // path — including the cancelled early `return`.
      if (ctx.owns(owner)) queueDelivery.scheduleQueueDrain(owner);
    }
  }


  const queueDelivery = createQueueDelivery(ctx, {
    // The single recursion edge: queued deliveries call back into this module's prompt().
    sendPrompt: (text, attachments, options) => prompt(text, attachments, options),
  });
  const queuePublic: QueueDeliveryPublic = queueDelivery;

  return { ...queuePublic, prompt };
}
