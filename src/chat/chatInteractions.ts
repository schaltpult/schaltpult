// The interaction cluster out of createChatAggregate (CORE-7). Owns the
// pending/answered cards, the receipt-time auto-approve policy and the
// chat-lifetime auto-approve toggle. Owner scope and the shared row/queue
// sequence counter arrive as ports; the aggregate keeps ONE `seq`.

import type { PermissionOptionView, RegisterPendingInteraction } from "../connection/agentRequestTypes.js";
import type { createTimelineReducer } from "../timeline/reducer.js";
import type { TurnWatchdog } from "../host/turnWatchdog.js";
import type { SubagentTree } from "../subagents/subagentTree.js";
import type { ChildIdentity, PolicySnapshot, RequestOwnerScope } from "../subagents/interactions.js";
import { policyApplicationProbe, rootRequestKey, snapshotEffectivePolicy, trackerKeyFor } from "../subagents/interactions.js";
import type { OfferedRule, PendingInteraction } from "../wire/interactionTypes.js";
import { fieldsOf } from "../util/guards.js";
import { errorMessage } from "../util/errorMessage.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { chatDebug } from "./chatDebug.js";
import { describeDraft } from "./permissionRules.js";
import { scopeName } from "./permissionScope.js";
import type { ChatAggregateDeps, GenerationOwner } from "./chatTypes.js";

/** The one "allow once" answer a rule may give; undefined unless it is certain
 * which one that is. */
function onceOption(options: readonly PermissionOptionView[]): PermissionOptionView | undefined {
  const once = options.filter(option => option.kind === "allow_once");
  const [option] = once;
  if (option === undefined || once.length !== 1) return undefined;
  return options.filter(other => other.optionId === option.optionId).length === 1 ? option : undefined;
}

/** Every aggregate fact the moved bodies read. */
export type ChatInteractionsCtx = {
  readonly chatId: string;
  readonly cwd: string;
  /** The definition the running agent was launched with. */
  agentDefinition(): AgentDefinition;
  readonly deps: ChatAggregateDeps;
  readonly reducer: Pick<ReturnType<typeof createTimelineReducer>, "boundary" | "snapshot">;
  readonly subagents: Pick<SubagentTree, "child">;
  readonly watchdog: TurnWatchdog | null;
  owns(owner: GenerationOwner): boolean;
  current(): GenerationOwner | undefined;
  /** The aggregate's shared sequence counter (`nextRowId`, `nextQueueId`, interaction order). */
  nextSeq(): number;
};

export type ChatInteractions = {
  keyOfCard(card: PendingInteraction): string;
  publishInteractions(owner: GenerationOwner): void;
  clearSettledRequestContext(owner: GenerationOwner, card: PendingInteraction): void;
  registerPending(owner: GenerationOwner, input: RegisterPendingInteraction): void;
  dismissPending(owner: GenerationOwner, requestId: string | number, scope?: RequestOwnerScope): void;
  freezeCancelled(owner: GenerationOwner, card: PendingInteraction): void;
  pushAnswered(owner: GenerationOwner, card: Extract<PendingInteraction, { kind: "permission" }>, chosenOptionId: string, autoPicked: boolean): void;
  completeElicitationOn(owner: GenerationOwner, elicitationId: string): boolean;
  autoApprovePick(card: Extract<PendingInteraction, { kind: "permission" }>): PermissionOptionView | undefined;
  maybeAutoApprove(owner: GenerationOwner, card: Extract<PendingInteraction, { kind: "permission" }>): void;
  resolveInteraction(interactionId: string, result: unknown): boolean;
  cancelInteraction(interactionId: string): boolean;
  setAutoApprove(enabled: boolean): void;
  autoApprove(): boolean;
};

export function createChatInteractions(ctx: ChatInteractionsCtx): ChatInteractions {
  const { chatId, cwd, agentDefinition, deps, reducer, subagents, watchdog, owns, current, nextSeq } = ctx;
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
  function registerPending(owner: GenerationOwner, input: RegisterPendingInteraction): void {
    if (!owns(owner)) return;
    const trackerId = trackerKeyFor(
      input.requestId,
      input.child !== undefined ? { childId: input.child.childId, idKind: input.child.idKind } : undefined,
    );
    const dup = owner.interactions.find((c) => keyOfCard(c) === trackerId);
    if (dup) {
      // Mirror requestTracker semantics — a duplicate agent requestId
      // never registers a second card; the first stays the live one.
      deps.log.warn(`chatAggregate: duplicate agent requestId ${String(input.requestId)} — duplicate card dropped`);
      return;
    }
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
    owner.interactions.push({
      ...shown,
      ...position,
      interactionOrder,
      interactionId: `interaction-${interactionOrder}`,
      trackerId,
      ...(child !== undefined ? { child } : {}),
      ...(policy !== undefined ? { policy } : {}),
      ...(rule !== undefined ? { rule } : {}),
    } as PendingInteraction);
    chatDebug(deps, owner.identity, `interaction requested (kind=${input.kind}, interactionId=interaction-${interactionOrder}, subagent=${child !== undefined})`);
    publishInteractions(owner);
  }
  function dismissPending(owner: GenerationOwner, requestId: string | number, scope?: RequestOwnerScope): void {
    if (!owns(owner)) return;
    const id = trackerKeyFor(requestId, scope);
    const card = owner.interactions.find((c) => keyOfCard(c) === id);
    if (!card) return;
    owner.interactions = owner.interactions.filter((c) => c !== card);
    clearSettledRequestContext(owner, card);
    // A dismissed request freezes as a visible "Cancelled" audit card.
    freezeCancelled(owner, card);
    publishInteractions(owner);
  }
  /** Freeze a pending card as a visible "Cancelled" audit record —
   * the single invariant shared by dismiss, superseded resolve, and malformed
   * resolve paths; a card must never vanish silently. */
  function freezeCancelled(owner: GenerationOwner, card: PendingInteraction): void {
    chatDebug(deps, owner.identity, `interaction settled (kind=${card.kind}, interactionId=${card.interactionId}, outcome=cancelled)`);
    if (card.kind === "permission") {
      owner.answered.push({
        interactionId: card.interactionId,
        afterItemId: card.afterItemId,
        interactionOrder: card.interactionOrder,
        title: card.title,
        toolKind: card.toolKind,
        rawInput: card.rawInput,
        locations: card.locations,
        options: card.options,
        chosenOptionId: "",
        autoPicked: false,
        outcome: "cancelled",
        ...(card.child !== undefined ? { child: card.child } : {}),
      });
      owner.answered = owner.answered.slice(-10); // audit tail only, never unbounded
    } else {
      owner.answeredElicitations.push({ ...card, outcome: "cancelled" });
      owner.answeredElicitations = owner.answeredElicitations.slice(-10);
    }
  }
  function pushAnswered(owner: GenerationOwner, card: Extract<PendingInteraction, { kind: "permission" }>, chosenOptionId: string, autoPicked: boolean): void {
    chatDebug(deps, owner.identity, `interaction settled (kind=permission, interactionId=${card.interactionId}, outcome=answered, autoPicked=${autoPicked})`);
    owner.interactions = owner.interactions.filter((c) => c.interactionId !== card.interactionId);
    clearSettledRequestContext(owner, card);
    // The receipt-time snapshot's source rides the record
    // only for an actual auto-pick — no re-decision here.
    const policy = card.policy;
    const autoApprovalSource =
      !autoPicked || policy === undefined || policy.mode === "ask" ? undefined : policy.mode === "rule" ? "rule" : policy.source;
    owner.answered.push({
      interactionId: card.interactionId,
      afterItemId: card.afterItemId,
      interactionOrder: card.interactionOrder,
      title: card.title,
      toolKind: card.toolKind,
      rawInput: card.rawInput,
      locations: card.locations,
      options: card.options,
      chosenOptionId,
      autoPicked,
      outcome: "answered",
      ...(autoApprovalSource !== undefined ? { autoApprovalSource } : {}),
      ...(autoPicked && policy?.mode === "rule" ? { autoApprovalRule: policy.name } : {}),
      ...(card.child !== undefined ? { child: card.child } : {}),
    });
    owner.answered = owner.answered.slice(-10); // audit tail only, never unbounded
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
  /** Registration-time decision — a request pending when the toggle
   * flips was never registered under it, so it is never auto-answered. */
  function maybeAutoApprove(owner: GenerationOwner, card: Extract<PendingInteraction, { kind: "permission" }>): void {
    if (!owns(owner)) return;
    policyApplicationProbe.count++;
    // The ONLY policy-application function, deciding on the
    // receipt-time snapshot — a later toggle affects subsequent requests only.
    const pick = autoApprovePick(card);
    if (!pick) return; // no allow option — the visible card stays pending
    const resolved = owner.tracker.resolve(keyOfCard(card), {
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: pick.optionId } },
    });
    if (resolved) pushAnswered(owner, card, pick.optionId, true);
  }
  function resolveInteraction(interactionId: string, result: unknown): boolean {
    const owner = current();
    if (!owner || !owns(owner)) return false;
    const card = owner.interactions.find((c) => c.interactionId === interactionId);
    if (!card) return false;
    const resolved = owner.tracker.resolve(keyOfCard(card), { kind: "result", result });
    if (resolved && card.kind === "permission") {
      const optionId = fieldsOf(fieldsOf(result).outcome).optionId;
      if (owns(owner) && typeof optionId === "string") {
        pushAnswered(owner, card, optionId, false);
        return resolved;
      }
      // malformed outcome — freeze as a visible cancelled audit record
      // instead of dropping the card below with no trace.
      if (owns(owner)) freezeCancelled(owner, card);
    }
    owner.interactions = owner.interactions.filter((c) => c.interactionId !== interactionId);
    clearSettledRequestContext(owner, card);
    if (!resolved && owns(owner)) {
      // The tracker was already settled (superseded/duplicate id) —
      // freeze the card as a visible cancelled audit record, never let it
      // vanish silently.
      freezeCancelled(owner, card);
    }
    if (resolved && card.kind === "elicitation" && owns(owner)) {
      // Frozen elicitation audit record (renderer keeps the finished
      // URL card visible; elicitation/complete flips `finished` later).
      const action = fieldsOf(result).action;
      const outcome = action === "accept" || action === "decline" || action === "cancel" ? action : "cancelled";
      owner.answeredElicitations.push({ ...card, outcome });
      owner.answeredElicitations = owner.answeredElicitations.slice(-10);
      chatDebug(deps, owner.identity, `interaction settled (kind=elicitation, interactionId=${card.interactionId}, outcome=${outcome})`);
    }
    if (owns(owner)) publishInteractions(owner);
    return resolved;
  }
  function cancelInteraction(interactionId: string): boolean {
    const owner = current();
    if (!owner || !owns(owner)) return false;
    const card = owner.interactions.find((c) => c.interactionId === interactionId);
    if (!card) return false;
    const resolved = owner.tracker.resolve(keyOfCard(card), { kind: "cancelled" });
    if (!resolved) owner.cancelRequested.add(keyOfCard(card)); // the tracker entry is not registered yet
    owner.interactions = owner.interactions.filter((c) => c.interactionId !== interactionId);
    clearSettledRequestContext(owner, card);
    // The card must never vanish silently — cancelled audit record.
    freezeCancelled(owner, card);
    if (owns(owner)) publishInteractions(owner);
    return resolved;
  }
  function setAutoApprove(enabled: boolean): void {
    autoApproveChat = enabled;
    // The override is one aggregate-owned fact — every tab
    // of this chat mirrors it through the same interaction push.
    const owner = current();
    if (owner !== undefined && owns(owner)) publishInteractions(owner);
  }

  return {
    keyOfCard,
    publishInteractions,
    clearSettledRequestContext,
    registerPending,
    dismissPending,
    freezeCancelled,
    pushAnswered,
    completeElicitationOn,
    autoApprovePick,
    maybeAutoApprove,
    resolveInteraction,
    cancelInteraction,
    setAutoApprove,
    autoApprove: () => autoApproveChat,
  };
}
