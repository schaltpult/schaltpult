// Generation-owned session router.
// One instance per connection-generation owner — never module scope — so the
// routing table is rebuilt/invalidated wholesale on a generation swap and two
// roots reusing identical sessionIds can never collide.
// The root aggregate owns spawn/auth/prompt/queue; the router only maps an
// enclosing session id to root or an announced child node.

import type { ChildNode } from "./childNode.js";

export type RouteTarget =
  | { kind: "root" }
  | { kind: "child"; node: ChildNode }
  | { kind: "unknown" };

export interface SessionRouter {
  /** Resolve an enclosing session id: root (via the owner's live session id),
   * an announced child, or unknown. Never resolves by anything but the exact
   * session id scoped to THIS generation. */
  resolve(sessionId: string): RouteTarget;
  /** First valid announcement registers the child's live routing identity. */
  registerAnnouncement(childSessionId: string, node: ChildNode): void;
  unregisterAnnouncement(childSessionId: string): void;
  isAnnounced(sessionId: string): boolean;
  /** Read-only live table (known-participant set consumers). */
  announced(): ReadonlyMap<string, ChildNode>;
  /** Generation retire/loss — the table dies
   * wholesale; no reachable node handle survives the retired generation. */
  invalidate(): void;
}

export function createSessionRouter(rootSessionId: () => string | undefined): SessionRouter {
  const table = new Map<string, ChildNode>();
  return {
    resolve(sessionId) {
      if (sessionId === rootSessionId()) return { kind: "root" };
      const node = table.get(sessionId);
      return node !== undefined ? { kind: "child", node } : { kind: "unknown" };
    },
    registerAnnouncement(childSessionId, node) {
      table.set(childSessionId, node);
    },
    unregisterAnnouncement(childSessionId) {
      table.delete(childSessionId);
    },
    isAnnounced(sessionId) {
      return table.has(sessionId);
    },
    announced() {
      // Hand out a copy — the internal table must stay unreachable for
      // runtime mutation by consumers of the read-only contract.
      return new Map(table);
    },
    invalidate() {
      table.clear();
    },
  };
}
