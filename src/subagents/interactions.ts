// Child-owned interaction ownership — the identity,
// receipt-time policy snapshot and composite-key layer the root
// pendingInteractions machinery gains for child-scoped requests. Pure
// module: no state, no wire knowledge; the aggregate applies these at the
// same register/dismiss/resolve ports the root uses (20-CONTEXT "Request
// Ownership & Policy Inheritance").

/** Durable settings layer that supplied an allow-all value. */
export type DurableAutoApproveLayer = "global" | "project";

/** Durable approval policy read at request time: the mode plus the layer that
 * defines it, so provenance survives into the settled-card audit record. */
export type DurableAutoApproveSetting =
  | { mode: "ask" }
  | { mode: "allowAll"; layer: DurableAutoApproveLayer };

/** Settled-card provenance of an automatic approval: either durable layer or
 * the chat-lifetime toggle, or an "always allow" rule of the user. */
export type AutoApprovalSource = "setting-global" | "setting-project" | "chat" | "rule";

/** JSON-RPC id kind — numeric and string ids are never interchangeable. */
export type RequestIdKind = "number" | "string";

/** Scope of an agent-initiated request as resolved at the choke point:
 * `childId` present iff the request's session id names an announced child. */
export type RequestOwnerScope = {
  childId?: string;
  idKind: RequestIdKind;
};

/** Receipt-time snapshot of the effective policy: read exactly
 * once at registration — a later toggle affects subsequent requests only,
 * never a card already pending under the old snapshot. An allow-all snapshot
 * names its authority so the settled card can say
 * which layer (global settings, project settings, or this conversation)
 * enabled the automatic approval. */
export type PolicySnapshot =
  | { mode: "ask" }
  | { mode: "allowAll"; source: AutoApprovalSource }
  /** One saved rule covers exactly this request; `name` says which. */
  | { mode: "rule"; name: string };

export function snapshotEffectivePolicy(
  setting: DurableAutoApproveSetting | undefined,
  chatOverride: boolean,
): PolicySnapshot {
  // Durable `allowAll` alone is sufficient: it wins even when the chat toggle
  // is also on, so the source never implies the toggle overrode the setting.
  // The named layer is the one that defined it.
  if (setting?.mode === "allowAll") {
    return {
      mode: "allowAll",
      source: setting.layer === "project" ? "setting-project" : "setting-global",
    };
  }
  if (chatOverride) return { mode: "allowAll", source: "chat" };
  return { mode: "ask" };
}

/** Child identity frozen onto an interaction record at creation —
 * audit cards identify the acting child even for automatic approvals. */
export type ChildIdentity = {
  childId: string;
  childSessionId: string;
  label: string;
  rootChatId: string;
  rootSessionId: string;
  generation: number;
};

/** Composite tracker/lookup key: (childId, id kind,
 * request id) within a generation-owned tracker — a same-id request from
 * another child/root/generation can never resolve or overwrite a foreign
 * record. Root-scoped requests keep the bare stringified id (byte-unchanged
 * root path). */
export function childRequestKey(
  requestId: string | number,
  scope: { childId: string; idKind: RequestIdKind },
): string {
  // Review fix: structural JSON tuple key. RequestIds arrive untrusted
  // over the wire, so a child key must live in a string space a bare root
  // requestId can never reproduce verbatim — rootRequestKey frames the rare
  // root id that would.
  return JSON.stringify(["child", scope.childId, scope.idKind, String(requestId)]);
}

const CHILD_KEY_PREFIX = '["child",';

/** Root key: the bare stringified id (root path byte-unchanged), except an
 * untrusted id whose text IS the child-key form is framed under ["root",…]
 * so it stays distinct from every child key. */
export function rootRequestKey(requestId: string | number): string {
  const s = String(requestId);
  return s.startsWith(CHILD_KEY_PREFIX) ? `["root",${JSON.stringify(s)}]` : s;
}

/** Tracker key for a request under an optional owner scope. */
export function trackerKeyFor(requestId: string | number, scope?: RequestOwnerScope): string {
  return scope?.childId !== undefined
    ? childRequestKey(requestId, { childId: scope.childId, idKind: scope.idKind })
    : rootRequestKey(requestId);
}

/** Test-only reachability probe: incremented at every call site of
 * the policy-application function. Production behavior unchanged; the
 * negative reachability test pins that elicitation/form/URL registration
 * paths never consult the policy. */
export const policyApplicationProbe = { count: 0 };
