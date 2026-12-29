// Host-side attention machinery — descendant pending/
// unread summaries, next-input traversal, notification episode grouping and
// Open revalidation, all as pure functions over host records (child
// interaction records + child node state). Spec §5 / §11 slice-3 boundary:
// no UI knowledge, no view state, no mutable state — the child view renders what
// this module computes.

import type { CardPrimaryState } from "../agentOverview/contract.js";
import { isWaitingState } from "../agentOverview/projection.js";

/** One descendant (subagent) node's attention-relevant host records. */
export type DescendantAttention = {
  childId: string;
  /** Unresolved child interaction records on this child. */
  pendingRequests: number;
  /** The child's transcript has unseen activity (host record, not view state). */
  unread: boolean;
  /** Deeper descendants (nested subagents). */
  children?: readonly DescendantAttention[];
};

/** A root chat's attention-relevant host records; `own*` fields are strictly
 * root-scoped — a child request never claims the root issued it. */
export type RootAttentionInput = {
  chatId: string;
  generation: number;
  /** The root's OWN primary state — never absorbs descendant records. */
  ownPrimary: CardPrimaryState;
  ownPendingRequests: number;
  ownUnread: boolean;
  descendants: readonly DescendantAttention[];
};

/** Subtree rollup of one descendant node — each request counts once at every
 * ancestor level by construction (the fold never visits a node twice). */
type DescendantRollup = { pendingRequests: number; unreadChildren: number };

/** Owner of an unresolved request: the root itself, or root → child path. */
export type RequestOwner = { chatId: string; childId?: string };

/** Fold a descendant subtree — one pending request contributes exactly one to
 * every ancestor's totals, never more globally. */
export function summarizeDescendants(node: DescendantAttention): DescendantRollup {
  let pendingRequests = node.pendingRequests;
  let unreadChildren = node.unread ? 1 : 0;
  for (const kid of node.children ?? []) {
    const sub = summarizeDescendants(kid);
    pendingRequests += sub.pendingRequests;
    unreadChildren += sub.unreadChildren;
  }
  return { pendingRequests, unreadChildren };
}

/** Clear unread ONLY for children whose transcript is actually displayed —
 * the existing visibility predicate passed in as a port. Viewing a
 * root transcript displays no child transcript, so no child unread clears.
 * Returns a new tree; the input is never mutated. */
export function clearChildUnread(
  r: RootAttentionInput,
  childTranscriptDisplayed: (childId: string) => boolean,
): DescendantAttention[] {
  const walk = (node: DescendantAttention): DescendantAttention => ({
    ...node,
    unread: node.unread && !childTranscriptDisplayed(node.childId),
    children: node.children?.map(walk),
  });
  return r.descendants.map(walk);
}

/** The root itself needs input: an unresolved request, a waiting turn, or a
 * sign-in gate — strict root scope, never a descendant record. */
function rootNeedsInput(r: RootAttentionInput): boolean {
  return r.ownPendingRequests > 0 || isWaitingState(r.ownPrimary);
}

/** Owners of the input one root is waiting on, in stable order: the root
 * itself first (pending request, waiting turn, or sign-in gate), then
 * descendant requests in pre-order (creation order). */
export function pendingOwners(r: RootAttentionInput): RequestOwner[] {
  const owners: RequestOwner[] = [];
  if (rootNeedsInput(r)) owners.push({ chatId: r.chatId });
  const walk = (node: DescendantAttention): void => {
    if (node.pendingRequests > 0) owners.push({ chatId: r.chatId, childId: node.childId });
    for (const kid of node.children ?? []) walk(kid);
  };
  for (const node of r.descendants) walk(node);
  return owners;
}

/** All unresolved owners across roots, stable creation order (§8.2 seam —
 * the same ordering the overview's next-input uses for root chats today). */
function allPendingOwners(roots: readonly RootAttentionInput[]): RequestOwner[] {
  return roots.flatMap(pendingOwners);
}

const sameOwner = (a: RequestOwner | undefined, b: RequestOwner): boolean =>
  a !== undefined && a.chatId === b.chatId && a.childId === b.childId;

/** Next input: traverse unresolved request owners across roots and children,
 * round-robin from the last visited owner (reuses the existing §8.2 stable
 * ordering seam — no second ordering). Pure: reveal/open are the caller's. */
export function nextInputOwner(
  roots: readonly RootAttentionInput[],
  lastVisited?: RequestOwner,
): RequestOwner | undefined {
  const owners = allPendingOwners(roots);
  if (owners.length === 0) return undefined;
  const at = lastVisited !== undefined ? owners.findIndex((o) => sameOwner(lastVisited, o)) : -1;
  return owners[(at + 1) % owners.length];
}

type RevalidatedOpen =
  | { status: "open"; owner: RequestOwner }
  | { status: "inert" };

/** Revalidate a notification Open: the root generation must still match and a
 * still-pending owner is selected from host records; if the original request
 * settled and none remains, the action is inert. Notification
 * dismissal is never an input — it can never answer a request. */
export function revalidateOpen(root: RootAttentionInput, generation: number): RevalidatedOpen {
  if (root.generation !== generation) return { status: "inert" };
  const owners = pendingOwners(root);
  if (owners.length === 0) return { status: "inert" };
  return { status: "open", owner: owners[0] };
}
