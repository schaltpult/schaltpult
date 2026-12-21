// P-5: the displayed-child presentation cluster out of attachView. The moved
// bodies are the pre-extraction text; only closure access became `ctx.*` and
// `state.*`. The five facts the cluster owns live in one `ChildPresentationState`
// record that `attachView` creates and shares by reference with the facts
// subscription (which reads `childDelivery` and `childRestoreInFlight`) and
// with the tab-origin handling (`vanishedForms`). No module-scope mutable state.

import type { ProjectRuntimes } from "./projects.js";
import type { ProjectRuntime } from "./projectTypes.js";
import { unreachableChildFacts } from "../presentation/unreachableChild.js";
import { createSnapshotDelivery, showChildFrame, type createChatViewPresenter } from "../presentation/chatViewPresenter.js";
import type { ChildFactsView, ChildRecoveryKind, HostMessage } from "../wire/protocol.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import { buildChildFacts } from "../host/childFactsView.js";
import { composeChildRecovery } from "../host/childRecoveryCopy.js";
import { childCancelConfirmation } from "../host/childCancelCopy.js";
import { decorateChildSnapshotItems } from "../presentation/childToolReceipt.js";
import { childStaleActionNotice } from "../application/chatCommands.js";
import { liveChat } from "./liveChat.js";
import { projectChatInteractions } from "../presentation/chatSemantics.js";
import { actionableChildPending } from "../application/panelHostState.js";
import type { PartialFormValues } from "../application/partialForms.js";
import { noticeFrame } from "../messages/noticeFrames.js";
import { refusesChildTarget, validateCommandAuthority } from "./commandAuthority.js";
import { childTargetOf } from "../subagents/restrictedActions.js";
import type { AuthorityFacts } from "./authority/types.js";
import type { PanelHostState } from "../wire/intentValidator.js";
import type { ConnectionState, ChatOpMessage, OpDelivery } from "./connectionState.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { ConnectionAccess } from "./connectionAccess.js";

/** The displayed child's per-connection bookkeeping. */
import type { Log } from "../util/log.js";
export type ChildPresentationState = {
  /** The displayed child's owning root is inside an explicit
   * load/resume — staged observations are suppressed until the terminal state. */
  childRestoreInFlight: boolean;
  /** Held form cards that left the pending set in this turn,
   * keyed by `[chatId, childId|null, interactionId]`. Fact events are
   * synchronous, so another tab's `resolveInteraction` fills this just before
   * that tab publishes `answered`; a key lives for that one turn. */
  readonly vanishedForms: Set<string>;
  /** The last child-recovery kind this connection posted. */
  lastChildRecovery: { chatId: string; childId: string; kind: ChildRecoveryKind } | undefined;
  childDelivery: OpDelivery | undefined;
  /** The last `child-facts` baseline this connection posted, so
   * a live patch carries only a displayed-value change. */
  lastPostedChildFacts:
    | { chatId: string; childId: string; facts: ChildFactsView; unavailable: boolean }
    | undefined;
};

export function createChildPresentationState(): ChildPresentationState {
  return {
    childRestoreInFlight: false,
    vanishedForms: new Set<string>(),
    lastChildRecovery: undefined,
    childDelivery: undefined,
    lastPostedChildFacts: undefined,
  };
}

export type ChildPresentationCtx = {
  /** The facts this connection shares with its handler modules (N-2). */
  readonly conn: ConnectionState;
  readonly deliveries: Map<string, OpDelivery>;
  readonly presenter: ReturnType<typeof createChatViewPresenter>;
  post(message: HostMessage): void;
  log: Log;
  publishRoots(): void;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
  bindProject(projectId: string): { resumed: boolean } | undefined;
  send(message: unknown): void;
  authorityFacts(): AuthorityFacts;
  readonly projects: Pick<ProjectRuntimes, "get">;
} & Pick<ConnectionAccess, "clearPresentedFieldFailures" | "setSurface" | "viewportExtras" | "pendingRuntime">;

/** One key for a held partial form: root and child forms never alias. */
export function formKeyOf(chatId: string, childId: string | undefined, interactionId: string): string {
  return JSON.stringify([chatId, childId ?? null, interactionId]);
}

export function createChildPresentation(ctx: ChildPresentationCtx, state: ChildPresentationState) {
  function disposeChildDelivery(): void {
    state.childDelivery?.cancel();
    state.childDelivery = undefined;
    state.lastPostedChildFacts = undefined;
    state.childRestoreInFlight = false;
    state.lastChildRecovery = undefined;
  }

  /** Staging strips every stale grant before the restore, whatever the
   * row projection says. */
  function withRecoveryFacts(built: { facts: ChildFactsView; unavailable: boolean }): { facts: ChildFactsView; unavailable: boolean } {
    const staged = built.facts.staging === true && built.facts.cancelPermitted !== false;
    return {
      ...built,
      // Every browser payload carries the host-built
      // confirmation copy; the fact may ride while the grant is withheld —
      // the renderer keys the control on `cancelPermitted`.
      facts: {
        ...built.facts,
        ...(staged ? { cancelPermitted: false } : {}),
        cancelConfirmation: childCancelConfirmation(),
        // The browser breadcrumb's last crumb is the
        // displayed location. Native facts never set this.
        currentCrumb: true,
      },
    };
  }

  /** One deduplicated recovery banner for
   * the displayed child. The sentence comes only from composeChildRecovery;
   * an unchanged kind posts nothing. */
  function postChildRecovery(
    chatId: string,
    childId: string,
    kind: ChildRecoveryKind,
    failure?: { reason: string; source?: string; timestamp?: string },
  ): void {
    if (ctx.conn.lease !== "active") return;
    if (ctx.conn.displayedChild?.chatId !== chatId || ctx.conn.displayedChild.childId !== childId) return;
    if (state.lastChildRecovery !== undefined
      && state.lastChildRecovery.chatId === chatId
      && state.lastChildRecovery.childId === childId
      && state.lastChildRecovery.kind === kind) return;
    state.lastChildRecovery = { chatId, childId, kind };
    const reason = failure?.reason ?? "The conversation could not be restored";
    const text = kind === "failed"
      ? composeChildRecovery({
          kind,
          reason,
          ...(failure?.source !== undefined ? { source: failure.source } : {}),
          ...(failure?.timestamp !== undefined ? { timestamp: failure.timestamp } : {}),
        })
      : composeChildRecovery({ kind });
    ctx.post({ t: "child-recovery", chatId, childId, kind, text });
  }

  /** The displayed child left the tree (retired generation,
   * no retained row). Demote it in place — never a root redirect. */
  function demoteDisplayedChild(chatId: string, childId: string): void {
    if (ctx.conn.lease !== "active") return;
    if (ctx.conn.displayedChild?.chatId !== chatId || ctx.conn.displayedChild.childId !== childId) return;
    const previous = state.lastPostedChildFacts !== undefined
      && state.lastPostedChildFacts.chatId === chatId
      && state.lastPostedChildFacts.childId === childId
      ? state.lastPostedChildFacts.facts
      : undefined;
    const entry = ctx.pendingRuntime()?.application()?.registry.get(chatId);
    const fallback: ChildFactsView = {
      designation: "Subagent",
      breadcrumb: [{ label: ctx.conn.rootsPresentation?.titleOf(chatId) ?? entry?.agentName ?? chatId, chatId }],
      pinnedNotice: "",
      cancelPermitted: false,
      cancelPending: false,
      historical: true,
      usage: null,
      usageHistorical: false,
      dirs: {},
    };
    const facts: ChildFactsView = {
      ...(previous ?? fallback),
      historical: true,
      cancelPermitted: false,
      cancelPending: false,
    };
    delete (facts as { staging?: true }).staging;
    state.childRestoreInFlight = false;
    state.lastPostedChildFacts = { chatId, childId, facts, unavailable: false };
    ctx.post({ t: "child-facts", chatId, childId, ...facts });
    ctx.post({
      t: "interactions",
      chatId,
      interactions: [],
      settled: [],
      settledElicitations: [],
      autoApprove: false,
      generation: entry?.chat.connectionIdentity()?.generation ?? 0,
    });
    postChildRecovery(chatId, childId, "unreachable");
  }

  /** A selection for an unannounced/retired child still answers with a
   * navigable unreachable child view instead of a silent no-op. */
  function presentUnreachableChild(
    runtime: ProjectRuntime,
    application: ChatApplication,
    chatId: string,
    childId: string,
  ): void {
    const entry = application.registry.get(chatId);
    if (entry === undefined) return;
    const previousChatId = ctx.conn.focusedChatId;
    ctx.clearPresentedFieldFailures(runtime.projectId, previousChatId);
    if (chatId !== previousChatId) ctx.clearPresentedFieldFailures(runtime.projectId, chatId);
    ctx.bindProject(runtime.projectId);
    ctx.conn.receivesProjectBroadcasts = true;
    ctx.ensureFactsSubscribed(runtime, application);
    ctx.ensureAuthSubscribed(runtime);
    ctx.deliveries.delete(chatId);
    disposeChildDelivery();
    ctx.conn.view = "show-child";
    ctx.conn.focusedChatId = chatId;
    ctx.conn.displayedChild = { chatId, childId };
    ctx.conn.viewContext.select({ kind: "chat", chatId, childId });
    ctx.conn.seenChats.add(chatId);
    const surfaceTitle = ctx.conn.rootsPresentation?.titleOf(chatId);
    // The child scope is a host fact, so a refresh restores it.
    ctx.setSurface({ kind: "chat", chatId, ...(surfaceTitle !== undefined ? { title: surfaceTitle } : {}), childId });
    const facts = unreachableChildFacts(surfaceTitle ?? entry.agentName, chatId);
    ctx.post(showChildFrame({ chatId, childId, cwd: entry.cwd, facts, unavailable: true }));
    state.lastPostedChildFacts = { chatId, childId, facts, unavailable: true };
    ctx.post({
      t: "interactions",
      chatId,
      interactions: [],
      settled: [],
      settledElicitations: [],
      autoApprove: false,
      generation: entry.chat.connectionIdentity()?.generation ?? 0,
    });
    postChildRecovery(chatId, childId, "unreachable");
    ctx.publishRoots();
  }

  /** The displayed child's one fact builder —
   * presentChild's activation payload and the live `child-facts` patch both
   * consume it, so they cannot drift (parity with the native panel). */
  function displayedChildFactsOf(
    application: ChatApplication,
    chatId: string,
    childId: string,
  ): { facts: ChildFactsView; unavailable: boolean } | undefined {
    const entry = application.registry.get(chatId);
    if (entry === undefined) return undefined;
    const tree = entry.chat.subagentTree();
    const row = tree === undefined ? undefined : flattenSubagentRows(tree).find(r => r.childId === childId);
    const node = entry.chat.childNodes().find(n => n.childId === childId);
    if (row === undefined || node === undefined) return undefined;
    return withRecoveryFacts(buildChildFacts({
      rootChatId: chatId,
      rootTitle: ctx.conn.rootsPresentation?.titleOf(chatId) ?? entry.agentName,
      row,
      node,
      bindingState: entry.chat.state().binding.state,
    }));
  }

  /** The shipped patch-versus-re-present rule, rewritten
   * against this connection. Only the displayed child is affected; a
   * structural `unavailable` flip re-presents, anything else posts one diffed
   * `child-facts` frame and never touches the timeline. */
  function postDisplayedChildFacts(
    runtime: ProjectRuntime,
    application: ChatApplication,
    chatId: string,
    childId: string,
  ): void {
    if (ctx.conn.lease !== "active") return;
    if (ctx.conn.displayedChild?.chatId !== chatId || ctx.conn.displayedChild.childId !== childId) return;
    const built = displayedChildFactsOf(application, chatId, childId);
    if (built === undefined) {
      // The child left the tree while displayed — demote in
      // place instead of leaving a stale, actionable strip on screen.
      demoteDisplayedChild(chatId, childId);
      return;
    }
    const retained = state.lastPostedChildFacts;
    const sameTarget = retained !== undefined && retained.chatId === chatId && retained.childId === childId;
    if (!sameTarget || retained.unavailable !== built.unavailable) {
      presentChild(runtime, application, chatId, childId);
      return;
    }
    if (JSON.stringify(retained.facts) === JSON.stringify(built.facts)) return;
    state.lastPostedChildFacts = { chatId, childId, facts: built.facts, unavailable: built.unavailable };
    ctx.post({ t: "child-facts", chatId, childId, ...built.facts });
  }

  /** The restricted child view from the existing child
   * node — zero ACP calls. Membership is revalidated against the live tree
   * before any presentation. */
  function presentChild(
    runtime: ProjectRuntime,
    application: ChatApplication,
    chatId: string,
    childId: string,
    recovery: "auto" | "defer" = "auto",
    restored = false,
  ): void {
    if (ctx.conn.lease !== "active") return;
    if (ctx.conn.boundProjectId !== undefined && ctx.conn.boundProjectId !== runtime.projectId) {
      ctx.log.warn("channel: child presentation refused — the connection is bound to another project");
      return;
    }
    const previousChatId = ctx.conn.focusedChatId;
    ctx.clearPresentedFieldFailures(runtime.projectId, previousChatId);
    if (chatId !== previousChatId) ctx.clearPresentedFieldFailures(runtime.projectId, chatId);
    const entry = application.registry.get(chatId);
    if (entry === undefined) return;
    const tree = entry.chat.subagentTree();
    const row = tree === undefined ? undefined : flattenSubagentRows(tree).find(r => r.childId === childId);
    const node = entry.chat.childNodes().find(n => n.childId === childId);
    if (row === undefined || node === undefined) {
      // A retired/unannounced selection answers with a
      // navigable unreachable view, never a silent no-op or a root redirect.
      presentUnreachableChild(runtime, application, chatId, childId);
      return;
    }
    ctx.bindProject(runtime.projectId);
    ctx.conn.receivesProjectBroadcasts = true;
    ctx.ensureFactsSubscribed(runtime, application);
    ctx.ensureAuthSubscribed(runtime);
    // Root ops pause while the child is displayed; returning to the root
    // installs a fresh snapshot (presentLiveChat), so its unfinished state
    // survives without a second buffer.
    ctx.deliveries.delete(chatId);
    // Re-presenting a child does not end the owning
    // root's restore. The restore flag outlives this internal dispose so staged
    // ops stay suppressed and the terminal binding state still re-presents and
    // posts its recovery sentence; only closure/root presentation clears it.
    // The flag belongs to the root whose binding set it (the one currently
    // displayed); presenting a child of a different root must not inherit it,
    // or that child's live ops would stay suppressed with nothing to
    // clear the flag.
    const restoreInFlight = state.childRestoreInFlight && ctx.conn.displayedChild?.chatId === chatId;
    disposeChildDelivery();
    state.childRestoreInFlight = restoreInFlight;
    ctx.conn.view = "show-child";
    ctx.conn.focusedChatId = chatId;
    ctx.conn.displayedChild = { chatId, childId };
    ctx.conn.viewContext.select({ kind: "chat", chatId, childId });
    ctx.conn.seenChats.add(chatId);
    const surfaceTitle = ctx.conn.rootsPresentation?.titleOf(chatId);
    // The child scope is a host fact, so a refresh restores it.
    ctx.setSurface({ kind: "chat", chatId, ...(surfaceTitle !== undefined ? { title: surfaceTitle } : {}), childId });
    const built = withRecoveryFacts(buildChildFacts({
      rootChatId: chatId,
      rootTitle: surfaceTitle ?? entry.agentName,
      row,
      node,
      bindingState: entry.chat.state().binding.state,
    }));
    ctx.post(showChildFrame({ chatId, childId, cwd: entry.cwd, facts: built.facts, unavailable: built.unavailable, restored }));
    // The diff baseline is exactly what this activation posted.
    state.lastPostedChildFacts = { chatId, childId, facts: built.facts, unavailable: built.unavailable };
    const snap = node.snapshot();
    const delivery = createSnapshotDelivery<ChatOpMessage>(op => ctx.post(op), op => op.rev);
    state.childDelivery = delivery;
    delivery.begin();
    ctx.presenter.postSnapshot(
      delivery,
      m => ctx.post(m),
      () => {},
      chatId,
      { rev: snap.rev, items: decorateChildSnapshotItems(snap.items, node, entry.cwd) },
      // This connection's own first-unseen marker, never the
      // node's native slot (which the browser host never writes).
      ctx.conn.rootsPresentation?.childFirstUnseen(chatId, childId)?.itemId ?? null,
      childId,
      ctx.viewportExtras(chatId, childId),
    );
    // The displayed child's one card set, with this tab's
    // retained partial forms under the child key.
    postInteractions(chatId, childId);
    // A fresh presentation clears a stale banner; an
    // unavailable retained child says why. A restore terminal state defers to
    // its own specific kind (staging is the only in-flight kind).
    if (recovery === "auto") {
      postChildRecovery(chatId, childId, state.childRestoreInFlight ? "staging" : built.unavailable ? "unavailable" : "none");
    }
    ctx.publishRoots();
  }

  /** The displayed child follows its owning
   * root's binding. A staging binding patches the strip facts and the banner;
   * the terminal state silently re-presents the child once from host facts and
   * says whether the restore succeeded, left a request-only context or failed.
   * Nothing here reconciles by child id or focus, and no child is restored. */
  function handleDisplayedChildBinding(
    runtime: ProjectRuntime,
    application: ChatApplication,
    chatId: string,
    childId: string,
    bindingState: string | undefined,
  ): void {
    if (bindingState === "restoration-required" || bindingState === "opening-existing") {
      state.childRestoreInFlight = true;
      postDisplayedChildFacts(runtime, application, chatId, childId);
      // Historical cards leave the actionable set before the restore starts.
      postInteractions(chatId, childId);
      postChildRecovery(chatId, childId, "staging");
      return;
    }
    if (state.childRestoreInFlight) {
      const built = displayedChildFactsOf(application, chatId, childId);
      state.childRestoreInFlight = false;
      if (built === undefined) {
        demoteDisplayedChild(chatId, childId);
        return;
      }
      // One silent re-presentation from host facts (fresh snapshot, no focus
      // move, no root view, no replayed prompt).
      presentChild(runtime, application, chatId, childId, "defer");
      const node = application.registry.get(chatId)?.chat.childNodes().find(n => n.childId === childId);
      if (bindingState === "failed-open") {
        const pinned = node?.requestOnly() !== undefined;
        postChildRecovery(chatId, childId, pinned ? "request-only" : "failed", {
          reason: "The conversation could not be restored",
        });
      } else if (built.unavailable) {
        postChildRecovery(chatId, childId, "unavailable");
      } else {
        postChildRecovery(chatId, childId, "none");
      }
      return;
    }
    postDisplayedChildFacts(runtime, application, chatId, childId);
  }

  /** Full pending/settled interaction push for one chat of the bound
   * project — actual context, verbatim options, frozen audit records. */
  function postInteractions(chatId: string, childId?: string): readonly { kind: string; requestId?: unknown }[] | undefined {
    const application = ctx.pendingRuntime()?.application();
    const chat = application?.registry.get(chatId)?.chat;
    if (!(application && chat)) return undefined;
    // A child view receives exactly its displayed child's set.
    const projection = projectChatInteractions(chatId, chat, childId);
    // A historical card is never posted as actionable;
    // a request-only pin keeps its card answerable through its owner tuple.
    const interactions = childId === undefined
      ? projection.interactions
      : (() => {
          const allowed = new Set(actionableChildPending(chat, childId).map(card => card.interactionId));
          return projection.interactions.filter(card => allowed.has(card.interactionId));
        })();
    // Partial values are per-connection facts, never chat projection.
    const partialForms: Record<string, PartialFormValues> = {};
    for (const card of interactions) {
      if (card.kind !== "elicitation" || card.mode !== "form") continue;
      const saved = ctx.conn.viewContext.partialForm({ chatId, ...(childId !== undefined ? { childId } : {}), interactionId: card.interactionId });
      if (saved.kind === "present") partialForms[card.interactionId] = saved.values;
    }
    ctx.post({ ...projection, interactions, partialForms });
    return interactions;
  }

  /** Drop this connection's partial values for cards no longer pending.
   * Child-owned form values are kept under their {chat, child,
   * interaction} key, so a root settlement never discards them. */
  function retainPartialForms(chatId: string): void {
    const chat = ctx.pendingRuntime()?.application()?.registry.get(chatId)?.chat;
    if (!chat) return;
    const pending = chat.pendingInteractions()
      .filter(card => card.kind === "elicitation" && card.mode === "form");
    ctx.conn.viewContext.retainPartialForms(chatId, pending.map(card => ({
      chatId,
      ...(card.child !== undefined ? { childId: card.child.childId } : {}),
      interactionId: card.interactionId,
    })));
  }

  /** Remember which held forms just left the pending
   * set, before they are pruned. Leaving alone explains nothing (turn cancel,
   * agent cancel, crash, retirement): only another tab's `answered` event,
   * published in the same synchronous turn, turns one into a notice. */
  function noteVanishedForms(chatId: string): void {
    const chat = ctx.pendingRuntime()?.application()?.registry.get(chatId)?.chat;
    if (!chat) return;
    // A staging/rollback re-presentation temporarily hides cards; that is not
    // a settlement.
    const binding = chat.state().binding?.state;
    if (binding === "restoration-required" || binding === "opening-existing") return;
    const held = ctx.conn.viewContext.partialFormsOf(chatId);
    if (held.length === 0) return;
    const pending = new Set(chat.pendingInteractions()
      .filter(card => card.kind === "elicitation" && card.mode === "form")
      .map(card => formKeyOf(chatId, card.child?.childId, card.interactionId)));
    for (const form of held) {
      const key = formKeyOf(chatId, form.childId, form.interactionId);
      if (pending.has(key)) continue;
      state.vanishedForms.add(key);
      queueMicrotask(() => state.vanishedForms.delete(key));
    }
  }

  /** One stale-action notice to the ANSWERING connection when
   * a child answer names a request that is no longer pending. The root path
   * stays byte-identical (no notice). */
  function postChildStaleNotice(chatId: string, childId: string | undefined): void {
    if (childId === undefined || ctx.conn.lease !== "active") return;
    ctx.send(childStaleActionNotice(chatId, childId));
  }

  /** One host sentence when an
   * authority refusal is child-shaped. Either the envelope named a child, or
   * the identical envelope would be authorized from the owning root view — so
   * the only reason it died is the displayed child view. Every other refusal
   * (lease, project, membership, payload) keeps its shipped shape. The frame
   * goes to THIS connection only and changes nothing. */
  function maybeChildTargetRefusedNotice(envelope: Record<string, unknown>, state: PanelHostState): void {
    if (ctx.conn.lease !== "active") return;
    const chatId = envelope.chatId;
    if (typeof chatId !== "string" || chatId.length === 0 || chatId.length > 128) return;
    // Only a command that may NEVER carry a child target is child-shaped; the
    // overview family and the child-owned answer surfaces have their own sinks.
    const named = typeof envelope.command === "string" && refusesChildTarget(envelope.command)
      ? childTargetOf(envelope)?.childId
      : undefined;
    // `live` is derived from the root presentation, so the equivalent root
    // state is explicit here — nothing else about the host changes.
    const rootShapedRefusal = ctx.conn.view === "show-child"
      && validateCommandAuthority(envelope, ctx.authorityFacts(), { ...state, view: "show-chat", live: true }).ok;
    if (named === undefined && !rootShapedRefusal) return;
    // Row-local when the named child IS the displayed one; otherwise the root
    // transcript row. A notice for another chat's child is dropped by its own
    // renderer, so it is never addressed there.
    const displayed = ctx.conn.displayedChild?.chatId === chatId ? ctx.conn.displayedChild.childId : undefined;
    const childId = named !== undefined && named === displayed ? named : displayed;
    // The sentence is a row-local timeline notice; the bar's record entry
    // follows the row (legacyMessages.recordFromItem).
    ctx.send(noticeFrame("child.target-refused", undefined, {
      chatId,
      ...(childId !== undefined ? { childId } : {}),
      tone: "warning",
    }));
  }

  /** A refused answer for a card that is already gone is stale, not
   * unauthorized — answer the click instead of dropping it silently. */
  function maybeChildAnswerStaleNotice(envelope: Record<string, unknown>): void {
    const command = envelope.command;
    if (command !== "chat/permission-answer" && command !== "chat/elicitation-answer" && command !== "chat/url-open-result") return;
    const chatId = envelope.chatId;
    const childId = envelope.childId;
    const interactionId = envelope.interactionId;
    if (typeof chatId !== "string" || typeof childId !== "string" || typeof interactionId !== "string") return;
    const projectId = typeof envelope.projectId === "string" ? envelope.projectId : ctx.conn.boundProjectId;
    if (projectId === undefined) return;
    const chat = liveChat(ctx.projects, projectId, chatId);
    const pending = chat?.pendingInteractions().some(c => c.interactionId === interactionId && c.child?.childId === childId) ?? false;
    if (pending) return;
    postChildStaleNotice(chatId, childId);
  }

  return {
    disposeChildDelivery,
    postChildRecovery,
    demoteDisplayedChild,
    presentUnreachableChild,
    postDisplayedChildFacts,
    presentChild,
    handleDisplayedChildBinding,
    postInteractions,
    retainPartialForms,
    noteVanishedForms,
    postChildStaleNotice,
    maybeChildTargetRefusedNotice,
    maybeChildAnswerStaleNotice,
  };
}
