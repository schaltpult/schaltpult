// 8D2: the prompt delivery lifecycle and queue out of createChatAggregate.
// One factory owns the chat-lifetime FIFO, the in-flight delivery union and the
// settling attempt promise; the aggregate keeps turn/lifecycle/connection logic
// and supplies every non-delivery read through the typed ctx. Moved bodies are
// the pre-extraction text; only closure access became `ctx.*`. No module-scope
// mutable state anywhere in this family.

import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { RequestError, type ContentBlock } from "@agentclientprotocol/sdk/unstable";
import {
  AttachmentSendError,
  buildBlocks,
  isPathInCwd,
  type AttachmentNotice,
  type BuildAttachment,
} from "../attachments/blockBuilder.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import {
  MAX_PROMPT_FRAME_BYTES,
  PROMPT_SESSION_ID_RESERVE_BYTES,
  PromptTooLargeError,
  promptFrameBytes,
} from "../attachments/promptBudget.js";
import type { ChatAggregateDeps, GenerationOwner, PromptSendOptions } from "./chatTypes.js";
import type { DeliveryCancelHandle } from "./chatDeliveryState.js";
import type { SessionOptionsCache } from "./sessionOptionsCache.js";
import { chatDebug, chatLog, chatNow, describeBlocks, redactDetail } from "./chatDebug.js";
import { classifyPromptFailure, isUserCancellation, markPostRequest, markPromptFailureLogged } from "../util/errors.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { QueuedPromptItem } from "./promptQueue.js";
import { createQueueDelivery, PromptCancelledError, type QueueDelivery } from "./queueDelivery.js";
import { establishmentError, mayCreateSession, type SessionBinding } from "../connection/sessionBinding.js";
import { type createTimelineReducer } from "../timeline/reducer.js";
import type { SessionMetaOp, TimelineItem, TimelineOp } from "../timeline/types.js";
import { type turnEvent } from "./turnState.js";
import { errorMessage } from "../util/errorMessage.js";
import type { RecordSpec } from "./agentMessages.js";
import type { TurnState } from "../domain/turn.js";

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
export type PromptDeliveryCtx = {
  readonly chatId: string;
  readonly cwd: string;
  readonly deps: ChatAggregateDeps;
  readonly owns: (owner: GenerationOwner) => boolean;
  readonly reducer: Pick<ReturnType<typeof createTimelineReducer>, "boundary" | "echoUser" | "settleEcho" | "dropEcho" | "snapshot">;
  /** `session/rewind` is under way: nothing may be sent until it ends. */
  rewinding(): boolean;
  isDisposed(): boolean;
  current(): GenerationOwner | undefined;
  lifecycle(): LifecycleState;
  turn(): TurnState;
  binding(): SessionBinding;
  setBinding(next: SessionBinding): void;
  setCreatingSession(next: boolean): void;
  /** True until a prompt is actually sent in a session this chat created. */
  firstPromptPending(): boolean;
  /** `session/new` succeeded; no prompt has gone out in the session yet. */
  markSessionCreated(): void;
  /** Mark that a prompt reached the wire handover. */
  markPromptSent(): void;
  protocolVersionOf(owner: GenerationOwner): ProtocolVersion | undefined;
  nextQueueId(): string;
  readonly sessionOptionsCache: Pick<SessionOptionsCache, "initialConfigOptions" | "adoptNewSession">;
  drainPending(owner: GenerationOwner): void;
  observeActivity(): void;
  /** `outcome` names how a turn ended when the event itself carries no stop reason (debug log only). */
  applyTurn(owner: GenerationOwner, event: Parameters<typeof turnEvent>[1], outcome?: string): boolean;
  emitOp(op: TimelineOp | SessionMetaOp): void;
  emitHostRow(item: TimelineItem): void;
  nextRowId(prefix: string): string;
  /** A failure as a record: the timeline row plus the bar entry (messages refactor 4A). */
  emitRecord(record: RecordSpec): void;
  /** The record for a failed prompt: classified for an agent answer, our own sentence otherwise. */
  promptFailureSpec(error: unknown, localDetail: string, protocol: ProtocolVersion | undefined): RecordSpec;
  publishInteractions(owner: GenerationOwner): void;
  settleV2Insertion(
    owner: GenerationOwner,
    echo: NonNullable<GenerationOwner["pendingEcho"]>,
    messageId: string | undefined,
  ): void;
  applyUpdate(owner: GenerationOwner, update: unknown): boolean;
  routeAuthError(owner: GenerationOwner, error: unknown): void;
  routePromptAuthError(owner: GenerationOwner, error: unknown): void;
  /** Host-lifecycle publication when the operation slot changes. */
  notifyStateChange(): void;
  /** Insertion observed on v2: an idle turn becomes active at that point. */
  noteV2Insertion(owner: GenerationOwner): void;
};

type PromptDeliveryMember =
  | "enqueuePrompt"
  | "enqueueNextPrompt"
  | "removeQueued"
  | "clearQueued"
  | "queuedPromptText"
  | "queueProjectionNow"
  | "waitingCount"
  | "queuePaused"
  | "schedulePrompt"
  | "updateScheduled"
  | "sendScheduled"
  | "restoreUnsent"
  | "unsentRows"
  | "discardForClose"
  | "notifyQueuedChange"
  | "settleDroppedQueued"
  | "pauseQueueOnStop"
  | "resumeQueue"
  | "scheduleQueueDrain"
  | "settleInFlightDelivery"
  | "notePromptSent";

export type PromptDelivery = Pick<QueueDelivery, PromptDeliveryMember> & {
  prompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: PromptSendOptions,
  ): Promise<AttachmentNotice[] | undefined>;
};

export function createPromptDelivery(ctx: PromptDeliveryCtx): PromptDelivery {
  // The delivery lifecycle — the handoff
  // row, its v1/v2 wire phase, the held-prompt cancel handle and the v2
  // draft-restore ledger are one union (src/chat/chatDeliveryState.ts).

  type PromptPeer = NonNullable<GenerationOwner["connection"]>["peer"];

  /** Prompt phase 1: capability-gated block construction. Throws; never settles the operation slot. */
  async function buildPromptBlocks(
    owner: GenerationOwner,
    text: string,
    attachments: readonly AttachmentDraft[],
  ): Promise<{ blocks: ContentBlock[]; notices: AttachmentNotice[] }> {
    const resolvePath = ctx.deps.resolveAttachmentPath ?? defaultResolveAttachmentPath;
    const resolvedCwd = await resolvePath(ctx.cwd);
    const inputs: BuildAttachment[] = [];
    for (const a of attachments) {
      // Byte-bearing drafts skip path resolution.
      if ("bytes" in a) {
        inputs.push({
          id: a.id,
          name: a.name,
          kind: a.kind,
          bytes: a.bytes,
          ...(a.mimeType !== undefined ? { mimeType: a.mimeType } : {}),
          ...(a.size !== undefined ? { size: a.size } : {}),
        });
      } else
      if ("imageBytes" in a) {
        inputs.push({
          id: a.id,
          name: a.name,
          imageBytes: a.imageBytes,
          ...(a.sniffedMime !== undefined ? { sniffedMime: a.sniffedMime } : {}),
          ...(a.size !== undefined ? { size: a.size } : {}),
        });
      } else {
        inputs.push({ ...a, inCwd: isPathInCwd(await resolvePath(a.fsPath), resolvedCwd) });
      }
    }
    const built = await buildBlocks({
      text,
      attachments: inputs,
      // Only THIS connection's initialize record gates embedding
      // and image blocks.
      capabilities: {
        embeddedContext: owner.capabilities?.promptEmbeddedContext === true,
        promptImage: owner.capabilities?.promptImage === true,
        promptAudio: owner.capabilities?.promptAudio === true,
      },
      ...(ctx.deps.readAttachmentBytes !== undefined ? { read: ctx.deps.readAttachmentBytes } : {}),
    });
    const failures: { attachmentId: string; name: string; reason: string }[] = [];
    for (const outcome of built.outcomes) {
      if (outcome.status !== "failed") continue;
      const draft = attachments.find((a) => a.id === outcome.attachmentId);
      failures.push({ attachmentId: outcome.attachmentId, name: draft?.name ?? outcome.attachmentId, reason: outcome.reason });
    }
    if (failures.length > 0) throw new AttachmentSendError(failures);
    return { blocks: built.blocks, notices: built.notices };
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
      kind: "imageBytes" in a || ("bytes" in a && a.kind === "image")
        ? "image"
        : "bytes" in a && a.kind === "audio" ? "audio" : "file",
      // Image bytes ride the echo envelope so the
      // reducer can build a host-validated inline preview; non-image
      // kinds stay label-only.
      ...("imageBytes" in a
        ? { image: { data: Buffer.from(a.imageBytes).toString("base64"), mimeType: a.sniffedMime } }
        : "bytes" in a && a.kind === "image"
          // OS-declared mime is unvalidated here while
          // the wire block passes it through — declare nothing and let
          // the sniffer be authoritative in the echo preview gate.
          ? { image: { data: Buffer.from(a.bytes).toString("base64"), mimeType: "" } }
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

  /** Prompt phase 4: the wire send and its settlement. The early bare returns
   * keep their meaning (undefined notices); the post-send return is the notices. */
  async function sendAndSettle(
    owner: GenerationOwner,
    peer: PromptPeer,
    payload: ContentBlock[],
    promptSignal: AbortSignal,
    options: PromptSendOptions | undefined,
    v2: boolean,
    startedTurn: boolean,
    promptNotices: AttachmentNotice[],
    ownsOperation: () => boolean,
  ): Promise<AttachmentNotice[] | undefined> {
    try {
      const response = await peer.prompt({
        sessionId: owner.sessionId!,
        prompt: payload,
        signal: promptSignal,
        // C: one fresh key per v2 submission; a retry passes the stored
        // one. v1 never sends it.
        ...(v2
          ? { idempotencyKey: options?.idempotencyKey ?? randomUUID() }
          : {}),
      });
      if (!ownsOperation()) return;
      if (v2 && !startedTurn) ctx.noteV2Insertion(owner);
      if (response.completion === "state") {
        // v2: the response acknowledges insertion. The bubble is
        // created now and bound to the agent-owned messageId; the turn
        // keeps running until the idle state_update settles it.
        const echo = owner.pendingEcho;
        if (echo !== undefined) ctx.settleV2Insertion(owner, echo, response.accepted.messageId);
        // V9 Retry: the agent may answer a repeated idempotency key with
        // the original id and no new work; no idle update follows.
        if (
          options?.settleAfterAcceptance === true
          && startedTurn
          && !owner.foregroundSeen
          && ctx.turn().phase !== "idle"
        ) {
          ctx.applyTurn(owner, { type: "promptResponse" });
        }
      } else {
        // The turn settled — no later user chunk may claim the echo.
        ctx.reducer.settleEcho();
        ctx.applyTurn(owner, { type: "promptResponse", stopReason: response.stopReason });
      }
    } catch (error) {
      if (!ownsOperation()) {
        // V9 (D6c): on v2 an answer that arrived after retirement is
        // still the authoritative insertion boundary (`-32800` = never
        // inserted), and a lost response is uncertain. Rethrow so the
        // caller settles it; v1 keeps its shipped teardown silence.
        if (v2) {
          markPostRequest(error);
          throw error;
        }
        return;
      }
      // This is the one post-RPC throw site — mark the
      // ORIGINAL error before deciding what the echo row means. A definite
      // pre-execution failure withdraws it; any other outcome may have
      // executed, so the echo stays as the transcript's record of what was
      // sent (its text is never restored).
      markPostRequest(error);
      const classification = classifyPromptFailure(error);
      const withdrawEcho = (): void => {
        const items = ctx.reducer.snapshot();
        const drop = ctx.reducer.dropEcho();
        if (drop && drop.kind === "remove") {
          const index = items.findIndex(item => item.id === drop.id);
          const previous = index > 0 ? items[index - 1].id : null;
          let changed = false;
          for (const card of [...owner.interactions, ...owner.answered, ...owner.answeredElicitations]) {
            if (card.afterItemId === drop.id) { card.afterItemId = previous; changed = true; }
          }
          ctx.emitOp(drop);
          if (changed) ctx.publishInteractions(owner);
        }
      };
      if (v2) {
        // An ERROR RESPONSE to session/prompt on v2 always means the
        // message was not inserted (inserted prompts answer with their
        // messageId). D6a never created the bubble, so there is nothing
        // to withdraw; early updates wait for the response that never
        // names them. After an error ANSWER the buffered updates are about
        // other messages and still apply; with no answer they may be this
        // submission's own, so they are dropped with it.
        const buffered = error instanceof RequestError ? owner.pendingEcho?.buffered ?? [] : [];
        owner.pendingEcho = undefined;
        for (const entry of buffered) ctx.applyUpdate(owner, entry.update);
        // The turn settles only on an idle state_update. A turn this
        // prompt optimistically started reverts only when the agent never
        // reported foreground work (a rejection requires no transition).
        if (startedTurn && !owner.foregroundSeen && ctx.turn().phase !== "idle") {
          ctx.applyTurn(owner, {
            type: "promptResponse",
            ...(classification.outcome === "cancelled" ? { stopReason: "cancelled" } : {}),
          }, classification.outcome === "cancelled" ? "cancelled" : "failed");
        }
      } else if (classification.outcome === "failed") {
        // The prompt definitively never reached the agent —
        // withdraw the echo.
        withdrawEcho();
      } else {
        // Uncertain or cancelled: the row is already/also the record.
        ctx.reducer.settleEcho();
      }
      if (!v2) {
        if (classification.outcome === "cancelled") { ctx.applyTurn(owner, { type: "promptResponse", stopReason: "cancelled" }); return; }
        ctx.applyTurn(owner, { type: "promptResponse" }, "failed");
      }
      ctx.routePromptAuthError(owner, error);
      if (!ownsOperation()) return;
      // A user cancellation is expected; a real failure is logged here once and
      // marked so the direct-send caller does not log it a second time.
      const failureText = redactDetail(ctx.deps.redact, String(error));
      if (classification.outcome === "cancelled") {
        ctx.deps.log.debug(`chatAggregate: prompt cancelled: ${failureText}`);
      } else {
        ctx.deps.log.error(`chatAggregate: prompt failed: ${failureText}`);
        markPromptFailureLogged(error);
      }
      throw error;
    } finally { if (ownsOperation()) ctx.reducer.boundary(); }
    return promptNotices.length > 0 ? promptNotices : undefined;
  }

  function prompt(
    text: string,
    attachments?: readonly AttachmentDraft[],
    options?: PromptSendOptions,
  ): Promise<AttachmentNotice[] | undefined> {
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

  async function promptInner(
    text: string,
    attachments: readonly AttachmentDraft[] | undefined,
    options: PromptSendOptions | undefined,
    trace: PromptTrace,
  ): Promise<AttachmentNotice[] | undefined> {
    const owner = ctx.current();
    if (!ctx.isDisposed() && ctx.lifecycle().phase === "crashed") {
      trace.refusal = "chat-crashed";
      throw new Error("chat is not ready");
    }
    if (!owner || !ctx.owns(owner) || !owner.connection) {
      trace.refusal = "chat-disposed-or-not-started";
      throw new Error("chat disposed or not started");
    }
    // Only a provisional binding may lazy-create; a
    // failed open or pending restoration blocks with explicit recovery,
    // even when the lifecycle alone would still read "ready"-ish.
    // An auth-required binding blocks too — its session id
    // stays intentionally bound for the retained-intent retry.
    if (
      (owner.sessionId === undefined && !mayCreateSession(ctx.binding())) ||
      ctx.binding().state === "auth-required"
    ) {
      trace.refusal = `session-${ctx.binding().state}`;
      throw new Error(establishmentError(ctx.binding()) ?? "chat is not ready");
    }
    if (ctx.lifecycle().phase !== "ready") {
      trace.refusal = `chat-${ctx.lifecycle().phase}`;
      throw new Error("chat is not ready");
    }
    const peer = owner.connection.peer;
    const v2 = peer.protocolVersion === 2;
    // A v2 agent must not reject a prompt only because work is
    // active; the client drops its own mid-turn gate. v1 stays frozen.
    if (!v2 && ctx.turn().phase !== "idle") {
      trace.refusal = "turn-in-progress";
      throw new Error("a turn is already in progress");
    }
    if (owner.operation) {
      trace.refusal = "send-in-progress";
      throw new Error("a first send is already in progress");
    }
    if (ctx.rewinding()) {
      trace.refusal = "rewind-in-progress";
      throw new Error("the chat is going back to an earlier message");
    }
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
    let promptNotices: AttachmentNotice[] = [];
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
      // The ONLY block-construction site — capability-gated
      // embed/link decision with caps and send-time reads, before any
      // frame exists. A failed attachment aborts the whole turn (atomic:
      // no partial frame, no replay); the UI retains the draft.
      let blocks: ContentBlock[] | undefined;
      if (attachments !== undefined && attachments.length > 0) {
        const built = await buildPromptBlocks(owner, text, attachments);
        blocks = built.blocks;
        promptNotices = built.notices;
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
      ctx.reducer.boundary();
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
      return await sendAndSettle(owner, peer, payload, promptSignal, options, v2, startedTurn, promptNotices, ownsOperation);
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
        if (ctx.protocolVersionOf(owner) === 2 && ctx.turn().phase === "idle" && queueDelivery.waitingLength() === 0) {
          ctx.notifyStateChange();
        }
      }
      // Armed AFTER the slot clears, on EVERY settle
      // path — including the cancelled early `return`.
      if (ctx.owns(owner)) queueDelivery.scheduleQueueDrain(owner);
    }
  }


  const queueDelivery = createQueueDelivery(ctx, {
    prompt: (text, attachments, options) => prompt(text, attachments, options),
  });
  const queuePublic: Pick<QueueDelivery, PromptDeliveryMember> = queueDelivery;

  return { ...queuePublic, prompt };
}

/** Resolved path for cwd containment — unresolved on failure. */
async function defaultResolveAttachmentPath(fsPath: string): Promise<string> {
  try { return await realpath(fsPath); } catch { return fsPath; }
}
