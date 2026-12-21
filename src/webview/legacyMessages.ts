// What remains of the client adapter (messages refactor 2C, cut down in 5A and N-8):
// timeline-record rows and the web app's form-section pointers become `UserMessage`s for
// the message bar. The `notice` frame left this module in N-8: it carries a catalog code
// and is turned into its bar entry by `src/messages/noticeFrames.ts`. Pure: no DOM, no
// vscode; the caller supplies the clock value, so every translation is deterministic.
//
// Keys are stable per source, so a repeated frame replaces its entry in place. A toned
// timeline row carries its own sentence (rows come from many producers), so its entry uses
// the `timeline.record` pass-through code with the row's tone as severity.

import { CATALOG } from "../messages/catalog.js";
import type { CatalogEntry } from "../messages/catalog.js";
import type { Lifetime, MessageAnchor, MessageCode, MessageScope, Severity, UserMessage } from "../messages/model.js";

// ---- records: timeline rows with a tone -------------------------

export type RecordSource = {
  chatId: string;
  childId?: string;
  /** The timeline row the entry points at. */
  rowId: string;
  text: string;
  tone: "error" | "warning";
};

export function recordKey(source: Pick<RecordSource, "chatId" | "childId" | "rowId">): string {
  return `record:${source.chatId}:${source.childId ?? ""}:${source.rowId}`;
}

/** The bar entry for a toned timeline row; it stays while the row is current. */
export function recordMessage(source: RecordSource, now: number): UserMessage {
  return {
    key: recordKey(source),
    code: "timeline.record",
    text: source.text,
    scope: { kind: "chat", chatId: source.chatId, ...(source.childId !== undefined ? { childId: source.childId } : {}) },
    severity: source.tone,
    lifetime: "record",
    dismissible: true,
    createdAt: now,
    anchor: { kind: "timeline", rowId: source.rowId },
  };
}

/**
 * A timeline item that earns a record entry: a toned notice row. A row the host raised the
 * bar message for (`raised`: agent errors, stop reasons, prompt failures, a crash) earns none
 * here; the host's message is the entry.
 */
export function recordFromItem(
  chatId: string,
  childId: string | undefined,
  item: { type?: unknown; id?: unknown; text?: unknown; tone?: unknown; raised?: unknown },
): RecordSource | undefined {
  if (typeof item.id !== "string" || item.id === "") return undefined;
  if (item.raised === true) return undefined;
  const scope = childId !== undefined ? { childId } : {};
  if (item.type === "notice" && (item.tone === "error" || item.tone === "warning") && typeof item.text === "string") {
    return { chatId, ...scope, rowId: item.id, text: item.text, tone: item.tone };
  }
  return undefined;
}

// ---- web app form-section pointers (2D) ----------------------------------------
//
// Each writer owns a stable key, so an entry is cleared by its source and never
// by comparing text. Severity, lifetime and dismissibility come from the
// catalog entry of the code; a caller may override what the old surface said.

/** Keys of the three form sections the bar points at with "Go to". */
export const SECTION_KEYS = {
  delivery: "section:delivery",
  failedWork: "section:failed-work",
  rejectedWork: "section:rejected-work",
} as const;

/** `data-role` / id of the section a "Go to" focuses (the web shell resolves it). */
export const SECTION_CARDS = {
  delivery: "delivery-notice",
  failedWork: "failed-work",
  rejectedWork: "rejected-work",
} as const;

export type StatusSpec = {
  key: string;
  code: MessageCode;
  text: string;
  scope?: MessageScope;
  severity?: Severity;
  lifetime?: Lifetime;
  needsAction?: boolean;
  dismissible?: boolean;
  anchor?: MessageAnchor;
  count?: number;
  diagnosticRef?: number;
  silent?: boolean;
};

/** One status sentence as a bar message; the catalog entry of `code` supplies what the spec omits. */
export function statusMessage(spec: StatusSpec, now: number): UserMessage {
  const entry = CATALOG[spec.code] as CatalogEntry<unknown>;
  const needsAction = spec.needsAction ?? entry.needsAction;
  return {
    key: spec.key,
    code: spec.code,
    text: spec.text,
    scope: spec.scope ?? { kind: "app" },
    severity: spec.severity ?? entry.severity,
    lifetime: spec.lifetime ?? entry.lifetime,
    dismissible: spec.dismissible ?? entry.dismissible,
    createdAt: now,
    ...(needsAction === true ? { needsAction: true } : {}),
    ...(spec.anchor !== undefined ? { anchor: spec.anchor } : {}),
    ...(spec.count !== undefined && spec.count > 1 ? { count: spec.count } : {}),
    ...(spec.diagnosticRef !== undefined ? { diagnosticRef: spec.diagnosticRef } : {}),
    ...(spec.silent === true ? { silent: true } : {}),
  };
}
