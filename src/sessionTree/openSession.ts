// Shared pre-flight for opening a saved session row: reopen method, label,
// already-open shortcut, and the catalog/consent gates. Pure module.

import type { HistoryEntry } from "../chat/historyStore.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { SessionCapabilityRecord } from "../discovery/capabilityCache.js";
import { reopenOf, sessionLabel, shortCwd, type OpenSessionRef } from "./model.js";

export type OpenSessionVia = "load" | "resume" | "none";

type OpenSessionRefusalReason = "list-only" | "unknown-agent" | "consent-revoked";

export type OpenSessionPlanInput = {
  ref: OpenSessionRef;
  capabilities: SessionCapabilityRecord | undefined;
  historyEntry: Pick<HistoryEntry, "sessionId" | "title" | "firstPrompt"> | undefined;
  alreadyOpen: boolean;
  /** The current effective catalog entry for the agent, if any. */
  entry: CatalogEntry | undefined;
  /** Whether the current entry has a consent grant. */
  consented: boolean;
};

export type OpenSessionPlan =
  | { kind: "refuse"; reason: "list-only" }
  | { kind: "refuse"; reason: "unknown-agent" }
  | { kind: "refuse"; reason: "consent-revoked"; entry: CatalogEntry }
  | { kind: "open"; via: OpenSessionVia; label: string; alreadyOpen: boolean };

/** The label an opened session carries: the history label (truncated) or the
 * short session id, then the cwd basename. */
export function openSessionLabel(
  ref: Pick<OpenSessionRef, "sessionId" | "cwd">,
  historyEntry: Pick<HistoryEntry, "sessionId" | "title" | "firstPrompt"> | undefined,
): string {
  const name = historyEntry === undefined ? `Session ${ref.sessionId.slice(0, 8)}` : sessionLabel(historyEntry);
  return `${name} · ${shortCwd(ref.cwd)}`;
}

/** An already-open chat focuses first (zero RPC); otherwise the advertised
 * reopen method, the catalog entry and consent gate the open. */
export function planOpenSession(input: OpenSessionPlanInput): OpenSessionPlan {
  const via = reopenOf(input.capabilities);
  const label = openSessionLabel(input.ref, input.historyEntry);
  if (input.alreadyOpen) return { kind: "open", via, label, alreadyOpen: true };
  if (via === "none") return { kind: "refuse", reason: "list-only" };
  if (input.entry === undefined) return { kind: "refuse", reason: "unknown-agent" };
  if (!input.consented) return { kind: "refuse", reason: "consent-revoked", entry: input.entry };
  return { kind: "open", via, label, alreadyOpen: false };
}

type OpenSessionOutcomeLike =
  | { status: "focused" | "opened" | "kept" | "unsupported" | "unknown-agent" }
  | { status: "consent-required"; entry?: CatalogEntry }
  | { status: "failed"; reason?: "gone" | "unsupported" };

export type OpenSessionMessageOutcome =
  | { kind: "refusal"; reason: OpenSessionRefusalReason | "stale"; entry?: CatalogEntry }
  | ({ kind: "outcome" } & OpenSessionOutcomeLike);

export type OpenSessionMessageKey =
  | "session.list-only"
  | "agents.session-stale"
  | "agents.open-unknown-agent"
  | "agents.open-gone";

/** The browser Agents-row status keys an open outcome answers with. */
export type OpenSessionRowStatus =
  | "sessionStale"
  | "openUnknownAgent"
  | "openConsentRevoked"
  | "openUnsupported"
  | "openGone"
  | "openFailed";

/** What one open outcome/refusal means to a host: the browser row status, the
 * shared catalog notice, and the definition whose consent card applies. */
export type OpenSessionOutcomeEffects = {
  rowStatus?: OpenSessionRowStatus;
  noticeKey?: OpenSessionMessageKey;
  consentCard?: CatalogEntry;
};

/** One outcome/refusal → its host effects. Effects are absent when the outcome
 * presents nothing. */
export function openSessionOutcomeEffects(outcome: OpenSessionMessageOutcome): OpenSessionOutcomeEffects {
  if (outcome.kind === "refusal") {
    switch (outcome.reason) {
      case "list-only": return { rowStatus: "openUnsupported", noticeKey: "session.list-only" };
      case "unknown-agent": return { rowStatus: "openUnknownAgent", noticeKey: "agents.open-unknown-agent" };
      case "stale": return { rowStatus: "sessionStale", noticeKey: "agents.session-stale" };
      case "consent-revoked":
        return {
          rowStatus: "openConsentRevoked",
          ...(outcome.entry === undefined ? {} : { consentCard: outcome.entry }),
        };
    }
  }
  switch (outcome.status) {
    case "unsupported": return { rowStatus: "openUnsupported", noticeKey: "session.list-only" };
    case "unknown-agent": return { rowStatus: "openUnknownAgent", noticeKey: "agents.open-unknown-agent" };
    case "consent-required":
      return {
        rowStatus: "openConsentRevoked",
        ...(outcome.entry === undefined ? {} : { consentCard: outcome.entry }),
      };
    case "failed":
      switch (outcome.reason) {
        case "gone": return { rowStatus: "openGone", noticeKey: "agents.open-gone" };
        case "unsupported": return { rowStatus: "openUnsupported" };
        default: return { rowStatus: "openFailed" };
      }
    case "focused":
    case "opened":
    case "kept":
      return {};
  }
}

/** One outcome → catalog message key mapping for both hosts. Undefined = no
 * shared sentence (the host words it or stays silent). */
export function openSessionMessageKey(outcome: OpenSessionMessageOutcome): OpenSessionMessageKey | undefined {
  return openSessionOutcomeEffects(outcome).noticeKey;
}
