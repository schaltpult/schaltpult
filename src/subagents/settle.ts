// The ONE shared settle routine for a
// cancelled child's outstanding requests — permissions freeze as `cancelled`,
// elicitations resolve with `cancel`, exactly once, scoped to the target
// child. Built ON the child interaction records and the aggregate's
// existing freezeCancelled/tracker.resolve exactly-once semantics: this module
// projects WHICH cards belong to the cancelled child; the wiring site settles
// each through the tracker so a second settle call (late answer arriving after
// cancel, dispose race) is an inert no-op. The
// descendant-cancelled-idle and tree-retirement paths reuse this
// signature unchanged.

/** The child whose outstanding requests settle. */
export type SettleTarget = {
  childId: string;
  childSessionId: string;
};

/** A pending interaction card projected for settling (child interaction record shape —
 * the routine never mutates cards itself; the wiring site does). */
export type SettleCard = {
  interactionId: string;
  kind: "permission" | "elicitation";
  childId: string;
};

/** Ports the wiring site (chatAggregate) provides. `settleCard` performs the
 * actual exactly-once resolution through the owning generation's tracker +
 * freeze machinery — one call per projected card, never a second freeze path. */
export type SettlePorts = {
  /** The pending cards currently owned by one child (scoped projection —
   * sibling/root cards are never returned). */
  childCards(childId: string): SettleCard[];
  /** Settle one card exactly once: permission → cancelled freeze,
   * elicitation → cancel resolve. Inert for an already-settled card. */
  settleCard(card: SettleCard): void;
};

/** Settle the target child's outstanding requests through the shared
 * exactly-once machinery. Idempotent at the tracker level: cards settled by
 * an earlier call are no longer pending, so a repeated invocation projects an
 * empty (or already-inert) set and changes nothing. */
export function settleChildRequests(ports: SettlePorts, target: SettleTarget): void {
  for (const card of ports.childCards(target.childId)) {
    ports.settleCard(card);
  }
}
