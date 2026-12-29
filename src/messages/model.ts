// The message value shared by both hosts and both surfaces. Pure: no DOM, no vscode.

import type { CatalogParams } from "./catalogParams.js";

export type Severity = "info" | "success" | "warning" | "error";
export type Lifetime = "record" | "sticky" | "transient";

/** A place in the current surface a message can point at. */
export type FieldRef =
  | "composer"
  | `option:${string}`
  | `attachment:${string}`
  | `setting:${string}`;

export type MessageScope =
  | { kind: "app" }
  | { kind: "project"; projectId: string }
  | { kind: "chat"; chatId: string; childId?: string }
  | { kind: "field"; chatId?: string; projectId?: string; field: FieldRef };

/** A bar button. Intent routing is added in a later task. */
export type MessageAction = { id: string; label: string };

/** Catalog code: one per message. The copy lives in `catalog.ts`; the
 * declaration of every code lives in its `CatalogParams` entry. */
export type MessageCode = keyof CatalogParams;

export type MessageAnchor =
  | { kind: "timeline"; rowId: string }
  | { kind: "card"; cardId: string }
  | { kind: "field"; field: FieldRef };

export type UserMessage = {
  /** Stable identity: replace, clear and dismiss use it, never the text. */
  key: string;
  code: MessageCode;
  scope: MessageScope;
  severity: Severity;
  lifetime: Lifetime;
  /** Catalog headline. */
  text: string;
  /** Redacted technical detail, collapsed by default. */
  detail?: string;
  actions?: MessageAction[];
  /** The user must act on this message; it may use the line outside its chat. */
  needsAction?: boolean;
  dismissible: boolean;
  /** Dismissal applies to one episode. */
  episode?: number;
  /** Diagnostics-ring sequence for "Details". */
  diagnosticRef?: number;
  /** Creation time in ms, used for ordering and transient expiry. */
  createdAt: number;
  /** Merged repeats. */
  count?: number;
  anchor?: MessageAnchor;
  /** Shown but never announced: another message already speaks for it. */
  silent?: boolean;
  /**
   * `"host"`: raised by the host `MessageCenter`, so dismissal is host-owned and
   * the renderer sends `message/dismiss`. Absent: raised by the client adapter.
   */
  owner?: "host";
};

/** Bounds shared by the `message/*` intent validators (panel and standalone authority). */
export const MAX_MESSAGE_KEY_LENGTH = 200;
export const MAX_MESSAGE_ACTION_ID_LENGTH = 64;

export const SEVERITY_RANK: Record<Severity, number> = {
  success: 0,
  info: 1,
  warning: 2,
  error: 3,
};

type LineOrder = Pick<UserMessage, "severity" | "createdAt">;

/** Sort comparator: higher severity first, newer first within one severity. */
export function compareForLine(a: LineOrder, b: LineOrder): number {
  return SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.createdAt - a.createdAt;
}
