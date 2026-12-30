// The interaction cluster out of createChatAggregate (CORE-7). Owns the
// pending/answered cards, the receipt-time auto-approve policy and the
// chat-lifetime auto-approve toggle. Owner scope and the shared row/queue
// sequence counter arrive as ports; the aggregate keeps ONE `seq`.

import type { OpenRequestOptions, PermissionOptionView, RegisterPendingInteraction } from "../connection/agentRequestTypes.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { TurnWatchdog } from "../host/turnWatchdog.js";
import type { SubagentTree } from "../subagents/subagentTree.js";
import type { ChildIdentity, PolicySnapshot, RequestOwnerScope } from "../subagents/interactions.js";
import { rootRequestKey, snapshotEffectivePolicy, trackerKeyFor } from "../subagents/interactions.js";
import type { AnsweredElicitation, AnsweredPermission, OfferedRule, PendingInteraction } from "../wire/interactionTypes.js";
import { fieldsOf } from "../util/guards.js";
import { errorMessage } from "../util/errorMessage.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { createAbandonedRequests, type AbandonedRequests } from "./abandonedRequests.js";
import { chatDebug } from "./chatDebug.js";
import { describeDraft } from "./permissionRules.js";
import { scopeName } from "./permissionScope.js";
import { createRequestTracker, type Resolution, type TrackedRequest } from "./requestTracker.js";
import type { ChatRuntime, GenerationOwner } from "./chatTypes.js";

/** The one "allow once" answer a rule may give; undefined unless it is certain
 * which one that is. */
function onceOption(options: readonly PermissionOptionView[]): PermissionOptionView | undefined {
  const once = options.filter(option => option.kind === "allow_once");
  const [option] = once;
  if (option === undefined || once.length !== 1) return undefined;
  return options.filter(other => other.optionId === option.optionId).length === 1 ? option : undefined;
}

/** Every aggregate fact the moved bodies read. */
type ChatInteractionsCtx = Pick<
  ChatRuntime,
  | "chatId"
  | "cwd"
  | "deps"
  | "owns"
  | "current"
  | "turn"
  | "turnToken"
  | "applyTurn"
> & {
  /** The definition the running agent was launched with. */
  agentDefinition(): AgentDefinition;
  readonly reducer: Pick<ReturnType<typeof createTimelineReducer>, "boundary" | "snapshot">;
  readonly subagents: Pick<SubagentTree, "child">;
  readonly watchdog: TurnWatchdog | null;
  /** The aggregate's shared sequence counter (`nextRowId`, `nextQueueId`, interaction order). */
  nextSeq(): number;
};

/** How a request ended, as its audit card shows it. */
type SettledAs =
  | { kind: "answered"; optionId: string; autoPicked: boolean }
  | { kind: "elicitation"; outcome: AnsweredElicitation["outcome"] }
  | { kind: "cancelled" };

export type ChatInteractions = {
  publishInteractions(owner: GenerationOwner): void;
  openRequest<R>(owner: GenerationOwner, requestId: string | number, options: OpenRequestOptions<R>, scope?: RequestOwnerScope): TrackedRequest<R>;
  cancelCard(owner: GenerationOwner, card: PendingInteraction): boolean;
  /** The work that asked these ended without withdrawing them. */
  abandoned(owner: GenerationOwner, by: (requests: AbandonedRequests) => readonly string[]): PendingInteraction[];
  reanchor(owner: GenerationOwner, removed: ReadonlySet<string>, previous: string | null, settled: "keep" | "drop"): void;
  completeElicitationOn(owner: GenerationOwner, elicitationId: string): boolean;
  resolveInteraction(interactionId: string, result: unknown): boolean;
  cancelInteraction(interactionId: string): boolean;
  setAutoApprove(enabled: boolean): void;
  autoApprove(): boolean;
};

export function createChatInteractions(ctx: ChatInteractionsCtx): ChatInteractions {
  const { chatId, cwd, agentDefinition, deps, reducer, subagents, watchdog, owns, current, nextSeq, turn, turnToken, applyTurn } = ctx;
  let autoApproveChat = false; // Chat-lifetime only — dies with the aggregate

  // Host-owned pending interaction cards — register/dismiss/resolve
  // all ride the owning generation, so retirement clears them naturally.
  /** The composite tracker key a card resolves under —
   * child cards carry (childId, idKind, requestId); root cards keep the
   * bare stringified id (root path byte-unchanged). */
  const keyOfCard = (card: PendingInteraction): string => card.trackerId ?? rootRequestKey(card.requestId);
  /** The ONE pending-state publication choke point. Derives the
   * generation-scoped descendant-wait fact for the watchdog (both card kinds)
   * and publishes the card sets unchanged; a child-scoped card never touches
   * the root turn state. */
  function publishInteractions(owner: GenerationOwner): void {
    const awaiting = owner.interactions.some(
      (card) => card.child !== undefined && card.child.generation === owner.identity.generation,
    );
    watchdog?.descendantWait({ generation: owner.identity.generation }, awaiting);
    deps.onInteractionsChange?.(owner.interactions.slice(), owner.answered.slice());
  }
  function clearSettledRequestContext(owner: GenerationOwner, card: PendingInteraction): void {
    const child = card.child;
    if (child === undefined) return;
    const node = subagents.child(child.childId);
    const context = node?.requestOnly();
    if (context?.generation !== owner.identity.generation || context.rootSessionId !== child.rootSessionId) return;
    const requestIds = owner.interactions.filter((pending) => pending.child?.childId === child.childId && pending.child.rootSessionId === context.rootSessionId).map((pending) => pending.wireRequestId ?? pending.requestId);
    if (requestIds.length === 0) node?.clearRequestOnly();
    else node?.setRequestOnly({ ...context, requestIds });
  }
  /** The rule that would cover exactly this request; undefined: only ask. */
  function offeredRule(input: Extract<RegisterPendingInteraction, { kind: "permission" }>): OfferedRule | undefined {
    if (deps.permissionRules === undefined || input.facts === undefined) return undefined;
    const once = onceOption(input.options);
    if (once === undefined) return undefined;
    let asking = cwd;
    if (input.child !== undefined) {
      // A subagent can work in a directory of its own.
      const own = subagents.child(input.child.childId)?.effectiveDirs().cwd;
      if (own === undefined) return undefined;
      asking = own;
    }
    try {
      const draft = deps.permissionRules.draft(agentDefinition(), { facts: input.facts, directory: cwd, cwd: asking });
      return draft === undefined ? undefined : { draft, offer: { ...describeDraft(draft), optionId: once.optionId } };
    } catch (error) {
      deps.log.error(`chatAggregate: permission rule check failed: ${errorMessage(error)}`);
      return undefined;
    }
  }
  function policyFor(rule: OfferedRule | undefined): PolicySnapshot {
    const policy = snapshotEffectivePolicy(deps.autoApproveSetting?.(), autoApproveChat);
    if (policy.mode !== "ask" || rule === undefined || deps.permissionRules?.allows(rule.draft) !== true) return policy;
    return { mode: "rule", name: scopeName(rule.draft.scope) };
  }
  /** The card of a new request: its place, its owner and the policy at receipt. */
  function cardOf(owner: GenerationOwner, trackerId: string, input: RegisterPendingInteraction): PendingInteraction {
    reducer.boundary();
    const position = { afterItemId: reducer.snapshot().at(-1)?.id ?? null };
    const interactionOrder = nextSeq();
    // Child identity frozen at creation; the effective
    // Ask/Allow-all policy snapshotted at receipt — permissions only, the
    // elicitation path structurally never consults it.
    const child: ChildIdentity | undefined = input.child !== undefined
      ? {
          childId: input.child.childId,
          childSessionId: input.child.childSessionId,
          label: subagents.child(input.child.childId)?.displayTitle() ?? `Subagent ${input.child.childId}`,
          rootChatId: chatId,
          rootSessionId: owner.sessionId ?? "",
          generation: owner.identity.generation,
        }
      : undefined;
    const rule = input.kind === "permission" ? offeredRule(input) : undefined;
    const policy = input.kind === "permission" ? policyFor(rule) : undefined;
    // The raw frame has served its purpose; the card keeps what it shows.
    const { facts: _facts, ...shown } = { facts: undefined, ...input };
    return {
      ...shown,
      ...position,
      interactionOrder,
      interactionId: `interaction-${interactionOrder}`,
      trackerId,
      ...(child !== undefined ? { child } : {}),
      ...(policy !== undefined ? { policy } : {}),
      ...(rule !== undefined ? { rule } : {}),
    } as PendingInteraction;
  }

  /** The card's visible record once it is settled; the last ten of each kind stay. */
  function record(owner: GenerationOwner, card: PendingInteraction, as: SettledAs): void {
    const outcome = as.kind === "elicitation" ? as.outcome : as.kind;
    chatDebug(deps, owner.identity, `interaction settled (kind=${card.kind}, interactionId=${card.interactionId}, outcome=${outcome}${as.kind === "answered" ? `, autoPicked=${as.autoPicked}` : ""})`);
    if (card.kind === "elicitation") {
      const settled = as.kind === "elicitation" ? as.outcome : "cancelled";
      owner.answeredElicitations = [...owner.answeredElicitations, { ...card, outcome: settled }].slice(-10);
      return;
    }
    const policy = as.kind === "answered" && as.autoPicked && card.policy?.mode !== "ask" ? card.policy : undefined;
    const answer: AnsweredPermission = {
      interactionId: card.interactionId,
      afterItemId: card.afterItemId,
      interactionOrder: card.interactionOrder,
      title: card.title,
      toolKind: card.toolKind,
      rawInput: card.rawInput,
      locations: card.locations,
      options: card.options,
      chosenOptionId: as.kind === "answered" ? as.optionId : "",
      autoPicked: as.kind === "answered" && as.autoPicked,
      outcome: as.kind === "answered" ? "answered" : "cancelled",
      // Whose policy answered, frozen at receipt; only for a real automatic answer.
      ...(policy?.mode === "rule" ? { autoApprovalSource: "rule", autoApprovalRule: policy.name } : {}),
      ...(policy?.mode === "allowAll" ? { autoApprovalSource: policy.source } : {}),
      ...(card.child !== undefined ? { child: card.child } : {}),
    };
    owner.answered = [...owner.answered, answer].slice(-10);
  }

  /** What each connection's sessions asked and whether they still wait. */
  const abandonedOf = new WeakMap<GenerationOwner, AbandonedRequests>();
  function requestsOf(owner: GenerationOwner): AbandonedRequests {
    let requests = abandonedOf.get(owner);
    if (requests === undefined) abandonedOf.set(owner, requests = createAbandonedRequests());
    return requests;
  }
  function abandoned(owner: GenerationOwner, by: (requests: AbandonedRequests) => readonly string[]): PendingInteraction[] {
    const ids = by(requestsOf(owner));
    return owner.interactions.filter((card) => ids.includes(card.interactionId));
  }

  /** Takes a card out of the pending ones, exactly once, and leaves its record. */
  function close(owner: GenerationOwner, card: PendingInteraction, as: SettledAs): void {
    if (!owner.interactions.includes(card)) return;
    owner.interactions = owner.interactions.filter((c) => c !== card);
    requestsOf(owner).closed(card, card.child?.childId);
    clearSettledRequestContext(owner, card);
    record(owner, card, as);
    publishInteractions(owner);
  }

  /** The one end of a request from this side: the agent gets the resolution and
   * the card its record. False: the request had already ended. */
  function settle(owner: GenerationOwner, card: PendingInteraction, resolution: Resolution<unknown>, as: SettledAs): boolean {
    // A retired owner's cards still get their record: retirement ends the
    // requests of its subagents after it took the owner's authority.
    const wasOwned = owns(owner);
    // The record is set first: ending the request closes a card that is still open as cancelled.
    settling.set(card, as);
    const resolved = owner.tracker.resolve(keyOfCard(card), resolution);
    settling.delete(card);
    if (!wasOwned || owns(owner)) close(owner, card, resolved ? as : { kind: "cancelled" });
    return resolved;
  }
  const settling = new WeakMap<PendingInteraction, SettledAs>();

  /** Opens an agent request: its card, its answer and the root turn that waits
   * for it are one unit. The request ends through `settle`, or because the agent
   * withdraws it, the turn is cancelled or the generation ends; all of these
   * close the card. */
  function openRequest<R>(
    owner: GenerationOwner,
    requestId: string | number,
    { card: input, ...options }: OpenRequestOptions<R>,
    scope?: RequestOwnerScope,
  ): TrackedRequest<R> {
    const key = trackerKeyFor(requestId, scope);
    if (!owns(owner)) {
      // A separate registration cannot collide with even a duplicate retired ID.
      const retired = createRequestTracker<R>(deps.log);
      const request = retired.track(key, { responder: options.responder, cancelledResult: options.cancelledResult });
      retired.teardown();
      return request;
    }
    const existing = owner.tracker.get(key);
    if (existing) {
      deps.log.warn(`chatAggregate: duplicate agent requestId ${String(requestId)} — duplicate card dropped`);
      return existing as TrackedRequest<R>;
    }
    const childScoped = scope?.childId !== undefined;
    const card = input === undefined ? undefined : cardOf(owner, key, input);
    if (card !== undefined) {
      owner.interactions.push(card);
      requestsOf(owner).opened(card, card.child?.childId);
      chatDebug(deps, owner.identity, `interaction requested (kind=${card.kind}, interactionId=${card.interactionId}, subagent=${childScoped})`);
    }
    // The turn that waits for this request; a later turn is not its business.
    let waitingTurn: number | undefined;
    const request = owner.tracker.track(key, {
      ...options,
      // Cancelling the root turn never settles a subagent's request.
      turnScoped: !childScoped,
      onSettled: () => {
        if (!owns(owner)) return;
        if (card !== undefined) close(owner, card, settling.get(card) ?? { kind: "cancelled" });
        if (owns(owner) && waitingTurn !== undefined && waitingTurn === turnToken()) applyTurn(owner, { type: "requestResolved" });
        if (owns(owner)) options.onSettled?.();
      },
    }) as TrackedRequest<R>;
    if (request.settled) return request; // withdrawn before it was registered
    if (card !== undefined) publishInteractions(owner);
    // A listener may have answered the card, cancelled it or ended the chat.
    if (request.settled || !owns(owner)) return request;
    if (!childScoped && turn().phase === "cancelRequested") {
      owner.tracker.cancelPending();
      return request;
    }
    if (card?.kind === "permission") {
      // Decided on the policy at receipt: a later change affects later requests only.
      const pick = autoApprovePick(card);
      if (pick !== undefined) {
        const result = { outcome: { outcome: "selected", optionId: pick.optionId } };
        settle(owner, card, { kind: "result", result }, { kind: "answered", optionId: pick.optionId, autoPicked: true });
        return request;
      }
    }
    // Subagent work is independent of the root prompt turn.
    if (!childScoped && applyTurn(owner, { type: "requestPending" })) {
      waitingTurn = turnToken();
      if (request.settled && owns(owner)) applyTurn(owner, { type: "requestResolved" });
    }
    return request;
  }

  /** The transcript rows `removed` are gone: a card after one of them moves to
   * the row before. Settled cards of removed history can go with it. */
  function reanchor(owner: GenerationOwner, removed: ReadonlySet<string>, previous: string | null, settled: "keep" | "drop"): void {
    const orphaned = (card: { afterItemId?: string | null }): boolean =>
      typeof card.afterItemId === "string" && removed.has(card.afterItemId);
    const audits = [...owner.answered, ...owner.answeredElicitations].filter(orphaned);
    const open = owner.interactions.filter(orphaned);
    if (audits.length + open.length === 0) return;
    for (const card of settled === "keep" ? [...open, ...audits] : open) card.afterItemId = previous;
    owner.answered = owner.answered.filter((card) => !orphaned(card));
    owner.answeredElicitations = owner.answeredElicitations.filter((card) => !orphaned(card));
    publishInteractions(owner);
  }
  /** Three-id rule — the ACP elicitationId matches only a tracked,
   * not-yet-complete URL elicitation; unknown/repeated ids are no-ops. */
  function completeElicitationOn(owner: GenerationOwner, elicitationId: string): boolean {
    if (!owns(owner)) return false;
    const record = owner.answeredElicitations.find(
      (c) => c.elicitationId === elicitationId && c.finished !== true,
    );
    if (!record) return false;
    record.finished = true;
    publishInteractions(owner);
    return true;
  }
  /** The allow option an allow-all receipt would pick, or undefined when the
   * request stays visible. Single definition shared with the turn coalescing
   * below. */
  function autoApprovePick(card: Extract<PendingInteraction, { kind: "permission" }>): PermissionOptionView | undefined {
    // A rule allows this one request; it never hands a lasting permission to the agent.
    if (card.policy?.mode === "rule") return onceOption(card.options);
    if (card.policy?.mode !== "allowAll") return undefined;
    // The narrowest grant wins: a permanent one only when nothing else is offered.
    return card.options.find((o) => o.kind === "allow_once") ?? card.options.find((o) => o.kind === "allow_always");
  }
  function resolveInteraction(interactionId: string, result: unknown): boolean {
    const owner = current();
    const card = owner?.interactions.find((c) => c.interactionId === interactionId);
    if (owner === undefined || card === undefined || !owns(owner)) return false;
    if (card.kind === "permission") {
      const optionId = fieldsOf(fieldsOf(result).outcome).optionId;
      // A malformed outcome leaves a visible cancelled record, never no trace.
      return settle(owner, card, { kind: "result", result }, typeof optionId === "string"
        ? { kind: "answered", optionId, autoPicked: false }
        : { kind: "cancelled" });
    }
    // The finished URL card stays visible; elicitation/complete flips `finished` later.
    const action = fieldsOf(result).action;
    const outcome = action === "accept" || action === "decline" || action === "cancel" ? action : "cancelled";
    return settle(owner, card, { kind: "result", result }, { kind: "elicitation", outcome });
  }
  function cancelCard(owner: GenerationOwner, card: PendingInteraction): boolean {
    return settle(owner, card, { kind: "cancelled" }, { kind: "cancelled" });
  }
  function cancelInteraction(interactionId: string): boolean {
    const owner = current();
    const card = owner?.interactions.find((c) => c.interactionId === interactionId);
    return owner !== undefined && card !== undefined && owns(owner) && cancelCard(owner, card);
  }
  function setAutoApprove(enabled: boolean): void {
    autoApproveChat = enabled;
    // The override is one aggregate-owned fact — every tab
    // of this chat mirrors it through the same interaction push.
    const owner = current();
    if (owner !== undefined && owns(owner)) publishInteractions(owner);
  }

  return {
    publishInteractions,
    openRequest,
    cancelCard,
    abandoned,
    reanchor,
    completeElicitationOn,
    resolveInteraction,
    cancelInteraction,
    setAutoApprove,
    autoApprove: () => autoApproveChat,
  };
}
