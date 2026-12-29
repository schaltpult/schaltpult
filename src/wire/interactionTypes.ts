// The plain data shapes of host-owned interaction cards (pending and settled), shared by the chat
// aggregate that owns them and the wire/presentation projections that render them.

import type {
  PermissionOptionView,
  PermissionLocationView,
  RegisterPendingInteraction,
} from "../connection/agentRequestTypes.js";
import type { PermissionRuleDraft } from "../chat/permissionRules.js";
import type { PermissionRuleOffer } from "./protocol.js";
import type { AutoApprovalSource, ChildIdentity, PolicySnapshot } from "../subagents/interactions.js";

/** `offer` is what a view shows; `draft` is what is saved. */
export type OfferedRule = { readonly draft: PermissionRuleDraft; readonly offer: PermissionRuleOffer };

/** A host-owned pending interaction card. The
 * interactionId is host-assigned card identity; requestId maps to the
 * stringified JSON-RPC id (three-id rule). */
export type PendingInteraction =
  | (RegisterPendingInteraction & { kind: "permission"; interactionId: string; interactionOrder?: number; options: PermissionOptionView[]; afterItemId?: string | null; child?: ChildIdentity; policy?: PolicySnapshot; /** The "always allow" rule the card can offer. Host only. */ rule?: OfferedRule; trackerId?: string })
  | (RegisterPendingInteraction & { kind: "elicitation"; interactionId: string; interactionOrder?: number; afterItemId?: string | null; child?: ChildIdentity; trackerId?: string });
/** A settled permission card kept as a pre-frozen audit record —
 * auto-picked ones render exactly like user-answered ones. */
export type AnsweredPermission = {
  interactionId: string;
  afterItemId?: string | null;
  interactionOrder?: number;
  title: string;
  toolKind?: string;
  rawInput?: string;
  locations?: PermissionLocationView[];
  options: PermissionOptionView[];
  chosenOptionId: string;
  autoPicked: boolean;
  /** The receipt-time authority behind an auto-pick. Present
   * only on auto-picked settles; explicit answers and cancellations carry no
   * source at all. */
  autoApprovalSource?: AutoApprovalSource;
  /** The rule behind an auto-pick, in one line. */
  autoApprovalRule?: string;
  /** Identifies the acting child, incl. auto-picks. */
  child?: ChildIdentity;
  /** Dismissed/cancelled requests freeze as "Cancelled", not "Answered". */
  outcome: "answered" | "cancelled";
};
/** A settled elicitation card kept as a frozen audit record; URL cards
 * additionally track elicitation/complete via `finished`. */
export type AnsweredElicitation = {
  afterItemId?: string | null;
  kind: "elicitation";
  interactionId: string;
  interactionOrder?: number;
  mode: string;
  message: string;
  url?: string;
  urlHost?: string;
  urlOpenable?: boolean;
  elicitationId?: string;
  outcome: "accept" | "decline" | "cancel" | "cancelled";
  finished?: boolean;
  child?: ChildIdentity;
};

/** A card's owner scope: no `child` is the root; a `child` is that child's card. */
export type OwnerScopeCard = { readonly child?: { readonly childId: string } };

/** The one root/child ownership rule: `childId` undefined matches root cards only. */
export function ownerInScope(card: OwnerScopeCard, childId: string | undefined): boolean {
  return (card.child?.childId ?? undefined) === childId;
}
