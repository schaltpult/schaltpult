// The updates that have the same shape in both protocol versions. Only the vocabulary of a plan entry differs, so each
// version passes its own entry reader. A malformed update gives nothing.

import { CLEAR, set, type NormalizedPlanEntry, type NormalizedUpdate } from "./normalized.js";
import { adaptSessionMessage, adaptSessionMessageChunk, adaptSubagentUpdate } from "./subagentWire.js";
import { isPlainObject, nonEmptyString } from "../util/guards.js";

type PlanEntries = (raw: readonly unknown[]) => (NormalizedPlanEntry | null)[];

export function normalizePlanUpdate(update: Record<string, unknown>, planEntries: PlanEntries): NormalizedUpdate[] {
  const { plan } = update;
  if (!isPlainObject(plan) || !nonEmptyString(plan.planId) || !nonEmptyString(plan.type)) return [];
  const { planId, type } = plan;
  if (type === "items") {
    if (!Array.isArray(plan.entries)) return [];
    return [{ kind: "plan", plan: { planId, type, entries: set(planEntries(plan.entries)), markdown: CLEAR } }];
  }
  if (type === "markdown") {
    if (typeof plan.content !== "string") return [];
    return [{
      kind: "plan",
      plan: {
        planId, type, entries: CLEAR, markdown: set(plan.content),
        ...(nonEmptyString(plan.path) ? { path: plan.path } : {}),
      },
    }];
  }
  // Custom/future content type: it still replaces the plan with this id; the
  // raw payload is kept for forwarding or a generic display (extensibility).
  return [{ kind: "plan", plan: { planId, type, entries: CLEAR, markdown: CLEAR, raw: plan } }];
}

export function normalizePlanRemoved(update: Record<string, unknown>): NormalizedUpdate[] {
  return nonEmptyString(update.planId) ? [{ kind: "planRemoved", planId: update.planId }] : [];
}

/** severity is an open enum; title is the required stand-alone text. */
export function normalizeNotice(update: Record<string, unknown>): NormalizedUpdate[] {
  const { severity, title, description } = update;
  if (!nonEmptyString(severity) || !nonEmptyString(title)) return [];
  return [{ kind: "notice", notice: { severity, title, ...(typeof description === "string" ? { description } : {}) } }];
}

export function normalizeCursor(update: Record<string, unknown>): NormalizedUpdate[] {
  const { cursorId, anchor, capabilities } = update;
  if (typeof cursorId !== "string") return [];
  return [{
    kind: "cursor",
    cursor: { cursorId, ...(anchor !== undefined ? { anchor } : {}), ...(capabilities !== undefined ? { capabilities } : {}) },
  }];
}

export function normalizeSubagent(update: Record<string, unknown>): NormalizedUpdate[] {
  const ops = adaptSubagentUpdate(update);
  return ops === undefined ? [] : [{ kind: "subagent", ops }];
}

export function normalizeSessionMessage(update: Record<string, unknown>): NormalizedUpdate[] {
  const ops = adaptSessionMessage(update);
  return ops === undefined ? [] : [{ kind: "sessionMessage", ops }];
}

export function normalizeSessionMessageChunk(update: Record<string, unknown>): NormalizedUpdate[] {
  const ops = adaptSessionMessageChunk(update);
  return ops === undefined ? [] : [{ kind: "sessionMessageChunk", ops }];
}
