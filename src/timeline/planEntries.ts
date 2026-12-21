// Plan entry normalisation. Split from reducer.ts unchanged.

import { PLAN_STATUSES } from "../protocol/planVocabulary.js";
import type { PlanEntryPriority, PlanEntryStatus, PlanEntryView } from "./types.js";
import type { Log } from "../util/log.js";

/** Host cap on rendered plan entries. */
const PLAN_ENTRY_CAP = 100;

/** Presentation for the shared known statuses; anything else is preserved as
 *  raw text (v2 enums are open, so rejecting an unknown status would drop a
 *  valid entry). The normalisers decide membership (`statusKnown`). */
const PLAN_STATUS_VIEWS: Record<string, { glyph: string; label: string }> = {
  completed: { glyph: "✓", label: "completed" },
  in_progress: { glyph: "◐", label: "in progress" },
  pending: { glyph: "○", label: "pending" },
  cancelled: { glyph: "⊘", label: "cancelled" },
} satisfies Record<(typeof PLAN_STATUSES)[number], { glyph: string; label: string }>;

/** The normalisers resolve the version vocabulary; the reducer only requires
 *  a non-empty string so a v2 open-enum value still renders raw. */
function isPlanStatus(value: unknown): value is PlanEntryStatus {
  return typeof value === "string" && value.length > 0;
}

function isPlanPriority(value: unknown): value is PlanEntryPriority {
  return typeof value === "string" && value.length > 0;
}

/** Skip malformed entries with a log line and bound the
 * rendered list. A valid [] stays a valid plan. */
export function normalizePlanEntries(raw: readonly unknown[], log: Log): PlanEntryView[] {
  const out: PlanEntryView[] = [];
  let skipped = 0;
  for (const entry of raw) {
    if (out.length >= PLAN_ENTRY_CAP) {
      log.warn(`[timeline] plan entries truncated to ${PLAN_ENTRY_CAP}`);
      break;
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      skipped += 1;
      continue;
    }
    const candidate = entry as {
      content?: unknown;
      status?: unknown;
      priority?: unknown;
      statusKnown?: unknown;
      priorityKnown?: unknown;
    };
    if (typeof candidate.content !== "string" || candidate.content.length === 0) {
      skipped += 1;
      continue;
    }
    if (!isPlanStatus(candidate.status)) {
      skipped += 1;
      continue;
    }
    if (!isPlanPriority(candidate.priority)) {
      skipped += 1;
      continue;
    }
    const view = PLAN_STATUS_VIEWS[candidate.status];
    out.push({
      content: candidate.content,
      status: candidate.status,
      priority: candidate.priority,
      glyph: view?.glyph ?? "○",
      statusLabel: view?.label ?? candidate.status,
      priorityLabel: `Priority: ${candidate.priority}`,
      // The normalisers annotate open-enum (v2) entries; v1 entries carry no
      // flags. Copy only booleans so hand-built lax values add no keys.
      ...(typeof candidate.statusKnown === "boolean" ? { statusKnown: candidate.statusKnown } : {}),
      ...(typeof candidate.priorityKnown === "boolean" ? { priorityKnown: candidate.priorityKnown } : {}),
    });
  }
  // One bounded diagnostic line per update, not one per entry.
  if (skipped > 0) log.warn(`[timeline] plan entries skipped: ${skipped}`);
  return out;
}
