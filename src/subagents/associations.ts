// Association lifecycle as a PURE module
// over explicit tree state (acpProjection.ts style: state in, {state, result}
// out). Structural validation runs BEFORE any mutation; rejected ops leave
// the input state untouched (immutability on rejection is asserted by tests).
// Patch application consumes the adapter's explicit keep/clear/set ops —
// nullable wire fields are never re-interpreted here (19-RESEARCH §3).
//
// All tree traversal is iterative (Map parent walk + visited set, spec §9) —
// deep protocol nesting must never consume the JavaScript call stack.

import type {
  DirectoryPatch,
  DirectoriesPatch,
  StateView,
  SubagentUpdateOps,
} from "../protocol/subagentWire.js";
import { applyPatch, type Patch } from "../protocol/normalized.js";
import { interpretWorkState, UNCONFIRMED, type WorkStateView } from "./workState.js";

export type DiagnosticKind =
  | "malformed-association"
  | "unannounced-traffic"
  | "unannounced-request"
  | "protocol-error";

/** Per-root diagnostic record (count + last message + kind) — messages are
 * host-written static descriptions, NEVER wire values. */
export type DiagnosticEntry = { count: number; lastMessage: string };

export type ChildRecord = {
  /** Host-minted opaque id ("c1","c2",…) bound to the root chat. */
  childId: string;
  /** Per-root-chat lifetime counter for the `Subagent N` fallback. */
  lifetime: number;
  childSessionId: string;
  parentSessionId: string;
  title?: string;
  description?: string;
  /** Whole-field replacement — the raw adapter StateView. */
  stateView: StateView | undefined;
  /** Truthful interpretation of the state patch stream — the association
   * snapshot. The live ChildNode's retained `lastWorkState()` owns grouping/
   * label evidence once a node exists; this snapshot is the fallback only
   * while none does (`childRowJoins.retainedWorkStateOf`). */
  workState: WorkStateView;
  capabilities?: Record<string, unknown>;
  /** Last reported directory patch ops (whole-field; effective materialization is separate). */
  dirs: { cwd: DirectoryPatch; additionalDirectories: DirectoriesPatch };
  meta?: Record<string, unknown>;
  /** Identity continuation state — provenance set while a
   * load/resume replay is staged (pending), committed by commitRestoration,
   * and cleared by the first non-`keep` state report outside a restore
   * window (fresh current state supersedes replay provenance). */
  restored?: "pending" | "committed";
};

/** A retired generation's child, keyed by its complete ancestor session-id
 * chain — a continuation candidate for the next generation. */
type RetainedChild = {
  childId: string;
  lifetime: number;
  chain: string[]; // [child sessionId, parent, …, root sessionId]
  title?: string;
  description?: string;
};

export type TreeState = {
  /** Live-generation children keyed by child session id (wholesale-invalidated on generation swap). */
  children: Map<string, ChildRecord>;
  nextChildId: number;
  /** Per-root lifetime counter — monotonic ACROSS connection generations. */
  nextLifetime: number;
  diagnostics: Map<DiagnosticKind, DiagnosticEntry>;
  retained: RetainedChild[];
};

type AssociationCtx = {
  rootChatId: string;
  rootSessionId: string;
  generation: number;
  /** Restore staging: when true, a chain-matching retained record
   * continues its identity (pending until commitRestoration). */
  restoring?: boolean;
};

type AssociationRejection =
  | "self-parent"
  | "cycle"
  | "root-as-child"
  | "reparent"
  | "unknown-parent"
  | "conflicting-ancestor-chain";

type AssociationResult =
  | { kind: "created"; child: ChildRecord }
  | { kind: "patched"; child: ChildRecord }
  | { kind: "retained-candidate"; child: ChildRecord }
  | { kind: "rejected"; reason: AssociationRejection; diagnostic: DiagnosticKind };

const REJECTION_DIAGNOSTIC: Record<AssociationRejection, string> = {
  "self-parent": "subagent_update announced a session as its own parent",
  cycle: "subagent_update would create a parent cycle",
  "root-as-child": "subagent_update announced the root session as a child",
  reparent: "subagent_update attempted to reparent an existing child",
  "unknown-parent": "subagent_update enclosed by an unannounced session",
  "conflicting-ancestor-chain": "restoration announced a conflicting ancestor chain",
};

export const REJECTION_MESSAGES = REJECTION_DIAGNOSTIC;

export function createTreeState(): TreeState {
  return {
    children: new Map(),
    nextChildId: 0,
    nextLifetime: 0,
    diagnostics: new Map(),
    retained: [],
  };
}

/** Bump the per-root diagnostic record (host-written message only — E12). */
export function bumpDiagnostic(state: TreeState, kind: DiagnosticKind, message: string): void {
  const entry = state.diagnostics.get(kind);
  if (entry === undefined) state.diagnostics.set(kind, { count: 1, lastMessage: message });
  else {
    entry.count += 1;
    entry.lastMessage = message;
  }
}

/** Ancestor session-id chain [child, parent, …, root] — iterative walk. */
export function ancestorChain(state: TreeState, childSessionId: string, rootSessionId: string): string[] {
  const chain = [childSessionId];
  let current: string | undefined = state.children.get(childSessionId)?.parentSessionId;
  const visited = new Set<string>([childSessionId]);
  while (current !== undefined && current !== rootSessionId && !visited.has(current)) {
    visited.add(current);
    chain.push(current);
    current = state.children.get(current)?.parentSessionId;
  }
  if (current !== undefined) chain.push(current);
  return chain;
}

export function applyAssociation(
  state: TreeState,
  ops: SubagentUpdateOps,
  ctx: AssociationCtx & { enclosingSessionId: string },
): { state: TreeState; result: AssociationResult } {
  const childSessionId = ops.childSessionId;
  const parentSessionId = ctx.enclosingSessionId;

  // --- structural rejection matrix: BEFORE any mutation -------
  if (childSessionId === parentSessionId) {
    return { state, result: { kind: "rejected", reason: "self-parent", diagnostic: "malformed-association" } };
  }
  if (childSessionId === ctx.rootSessionId) {
    return { state, result: { kind: "rejected", reason: "root-as-child", diagnostic: "malformed-association" } };
  }
  const existing = state.children.get(childSessionId);
  if (existing !== undefined && existing.parentSessionId !== parentSessionId) {
    return { state, result: { kind: "rejected", reason: "reparent", diagnostic: "malformed-association" } };
  }
  if (existing === undefined && parentSessionId !== ctx.rootSessionId) {
    const parentRecord = state.children.get(parentSessionId);
    if (parentRecord === undefined) {
      return { state, result: { kind: "rejected", reason: "unknown-parent", diagnostic: "malformed-association" } };
    }
    // Cycle check: walking up from the parent must never reach the child.
    const visited = new Set<string>([childSessionId]);
    let cursor: string | undefined = parentSessionId;
    while (cursor !== undefined && cursor !== ctx.rootSessionId) {
      if (visited.has(cursor)) {
        return { state, result: { kind: "rejected", reason: "cycle", diagnostic: "malformed-association" } };
      }
      visited.add(cursor);
      cursor = state.children.get(cursor)?.parentSessionId;
    }
  }

  // --- retained-identity continuation --------------------------
  if (existing === undefined && ctx.restoring === true) {
    const chain = [childSessionId, ...chainUpFrom(state, parentSessionId, ctx.rootSessionId)];
    const conflicting = state.retained.find((r) => r.chain[0] === childSessionId && !chainsEqual(r.chain, chain));
    if (conflicting !== undefined) {
      return { state, result: { kind: "rejected", reason: "conflicting-ancestor-chain", diagnostic: "protocol-error" } };
    }
    const match = state.retained.find((r) => chainsEqual(r.chain, chain));
    if (match !== undefined) {
      const child: ChildRecord = {
        childId: match.childId,
        lifetime: match.lifetime,
        childSessionId,
        parentSessionId,
        title: match.title,
        description: match.description,
        stateView: undefined,
        workState: UNCONFIRMED,
        capabilities: undefined,
        dirs: ops.dirs,
        restored: "pending",
      };
      applyPatches(child, ops);
      const next = cloneState(state);
      next.retained = next.retained.filter((r) => r !== match);
      next.children.set(childSessionId, child);
      return { state: next, result: { kind: "retained-candidate", child } };
    }
    // No chain match on a fresh root/generation: a coincident id NEVER merges.
  }

  // --- accepted: apply whole-field patches on a cloned state --------------
  const next = cloneState(state);
  const record: ChildRecord =
    existing !== undefined
      ? { ...existing, dirs: ops.dirs, ...(ctx.restoring === true ? { restored: "pending" as const } : {}) }
      : {
          childId: `c${++next.nextChildId}`,
          lifetime: ++next.nextLifetime,
          childSessionId,
          parentSessionId,
          stateView: undefined,
          workState: UNCONFIRMED,
          dirs: ops.dirs,
          ...(ctx.restoring === true ? { restored: "pending" as const } : {}),
        };
  applyPatches(record, ops);
  // A state report outside a restore window is fresh current state — replay
   // provenance is stale and must not keep the row in the inactive group.
  if (ctx.restoring !== true && ops.state.kind !== "keep") delete record.restored;
  next.children.set(childSessionId, record);
  return {
    state: next,
    result: existing !== undefined ? { kind: "patched", child: record } : { kind: "created", child: record },
  };
}

function applyPatches(record: ChildRecord, ops: SubagentUpdateOps): void {
  record.title = applyPatch(record.title, ops.title);
  record.description = applyPatch(record.description, ops.description);
  record.capabilities = applyPatch(record.capabilities, ops.capabilities);
  record.stateView = applyPatch(record.stateView, ops.state);
  record.workState = interpretWorkState(record.workState, ops.state);
  record.meta = applyPatch(record.meta, ops._meta);
}

/** The pure tree half of a failed-restore rollback: retains the staged
 * session ids the restored tree must keep, marks the retained records pending
 * again and returns the tree plus the child ids whose nodes the caller marks
 * historical (in retained order). */
export function rollbackTreeState(input: {
  stagingTree: TreeState;
  stagedTree: TreeState;
  replace: boolean;
  /** Child sessions with messages the restore did not replay. */
  continued: readonly string[];
  requestOnlyChains: readonly (readonly string[])[];
}): { tree: TreeState; historicalChildIds: string[] } {
  const { stagingTree, stagedTree, replace, continued, requestOnlyChains } = input;
  const retained = new Set<string>();
  if (!replace) {
    for (const sid of stagedTree.children.keys()) retained.add(sid);
  }
  for (const childSessionId of continued) {
    let sid: string | undefined = childSessionId;
    while (sid !== undefined && stagedTree.children.has(sid) && !retained.has(sid)) {
      retained.add(sid);
      sid = stagedTree.children.get(sid)?.parentSessionId;
    }
  }
  for (const chain of requestOnlyChains) {
    for (const sid of chain.slice(0, -1)) retained.add(sid);
  }
  const restored = new Map(stagingTree.children);
  const historicalChildIds: string[] = [];
  for (const sid of retained) {
    const record = stagedTree.children.get(sid);
    if (record !== undefined && (!restored.has(sid) || !replace)) {
      restored.set(sid, { ...record, stateView: undefined, workState: UNCONFIRMED, capabilities: undefined, restored: "pending" });
      historicalChildIds.push(record.childId);
    }
  }
  return {
    tree: { ...stagingTree, children: restored, nextChildId: stagedTree.nextChildId, nextLifetime: stagedTree.nextLifetime },
    historicalChildIds,
  };
}

/** Promote pending continuations to committed identity. */
export function commitRestoration(state: TreeState): TreeState {
  const next = cloneState(state);
  for (const record of next.children.values()) {
    if (record.restored === "pending") record.restored = "committed";
  }
  return next;
}

/**
 * V7: a v2 child's own `state_update` — the same whole-field replacement as a
 * parent-carried association state patch, applied to the child's record.
 * `clearProvenance` mirrors applyAssociation's rule: a state report outside
 * the child's replay window is fresh current state and supersedes replay
 * provenance. Returns `child: undefined` for an unknown session id.
 */
export function applyChildWorkState(
  state: TreeState,
  childSessionId: string,
  patch: Patch<StateView>,
  clearProvenance: boolean,
): { state: TreeState; child?: ChildRecord } {
  const existing = state.children.get(childSessionId);
  if (existing === undefined) return { state };
  const next = cloneState(state);
  const record: ChildRecord = { ...existing };
  record.stateView = applyPatch(record.stateView, patch);
  record.workState = interpretWorkState(record.workState, patch);
  if (clearProvenance && patch.kind !== "keep") delete record.restored;
  next.children.set(childSessionId, record);
  return { state: next, child: record };
}

/** The children a rewind removes: the named sessions and all their descendants,
 * live and retained. The ids are not used again: a removed child that the agent
 * announces once more is a new one. */
export function removeSubtrees(state: TreeState, sessionIds: Iterable<string>): { state: TreeState; childIds: string[] } {
  const gone = new Set(sessionIds);
  // A child is announced after its parent, so one pass in insertion order finds every descendant.
  for (const record of state.children.values()) if (gone.has(record.parentSessionId)) gone.add(record.childSessionId);
  const next = cloneState(state);
  const childIds: string[] = [];
  for (const [sessionId, record] of state.children) {
    if (!gone.has(sessionId)) continue;
    next.children.delete(sessionId);
    childIds.push(record.childId);
  }
  next.retained = state.retained.filter((child) => {
    if (!child.chain.some((sessionId) => gone.has(sessionId))) return true;
    childIds.push(child.childId);
    return false;
  });
  return { state: next, childIds };
}

/** Generation swap: retire live children into retained candidates (keyed by
 * their complete ancestor chain) and start a fresh live table. Lifetime
 * counters survive (per-root-chat, monotonic across generations). */
export function retireGeneration(state: TreeState, rootSessionId: string): TreeState {
  const next = cloneState(state);
  for (const record of next.children.values()) {
    next.retained.push({
      childId: record.childId,
      lifetime: record.lifetime,
      chain: ancestorChain(next, record.childSessionId, rootSessionId),
      ...(record.title !== undefined ? { title: record.title } : {}),
      ...(record.description !== undefined ? { description: record.description } : {}),
    });
  }
  next.children = new Map();
  return next;
}

function chainUpFrom(state: TreeState, from: string, rootSessionId: string): string[] {
  const chain: string[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined = from;
  while (cursor !== undefined && !visited.has(cursor)) {
    visited.add(cursor);
    chain.push(cursor);
    if (cursor === rootSessionId) break;
    cursor = state.children.get(cursor)?.parentSessionId;
  }
  return chain;
}

/** Retained-chain equality — the reconcile predicate for
 * pinned request-only contexts (exported for the aggregate's reconcile site). */
export function chainsEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function cloneState(state: TreeState): TreeState {
  return {
    children: new Map(state.children),
    nextChildId: state.nextChildId,
    nextLifetime: state.nextLifetime,
    // Copy both containers (entries included — bumpDiagnostic mutates
    // the entry objects) — the input state must stay untouched when a derived
    // state mutates them (retireGeneration pushes into retained).
    diagnostics: new Map([...state.diagnostics].map(([kind, entry]) => [kind, { ...entry }])),
    retained: [...state.retained],
  };
}
