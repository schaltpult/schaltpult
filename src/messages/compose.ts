// Building a `UserMessage` from a catalog code (messages refactor 3A/4C). Pure:
// no DOM, no vscode, no node. The host `MessageCenter` and the browser's local
// message sink share it, so both raise exactly the same value for the same
// event (copy, severity, lifetime and dismissibility come from the catalog).

import { CATALOG } from "./catalog.js";
import { boundedKeyPart } from "./keyPart.js";
import type { CatalogEntry, CatalogParams } from "./catalog.js";
import type {
  MessageAction,
  MessageAnchor,
  MessageCode,
  MessageScope,
  Severity,
  UserMessage,
} from "./model.js";

/** The fields a producer may set on top of the catalog entry. */
export type MessageOptions = {
  /** Replaces the default key `${code}:${scopeKey}`. */
  key?: string;
  episode?: number;
  detail?: string;
  actions?: MessageAction[];
  anchor?: MessageAnchor;
  diagnosticRef?: number;
  needsAction?: boolean;
  /** Replaces the catalog severity (an agent `notice` brings its own). */
  severity?: Severity;
  count?: number;
  silent?: boolean;
  owner?: "host";
  /** Host publish targeting; composition ignores them. */
  targetTabId?: string;
  originTabId?: string;
};

/** The identity part of a scope, used in default keys. */
export function scopeKey(scope: MessageScope): string {
  switch (scope.kind) {
    case "app":
      return "app";
    case "project":
      return `project:${scope.projectId}`;
    case "chat":
      return scope.childId === undefined ? `chat:${scope.chatId}` : `chat:${scope.chatId}:${scope.childId}`;
    case "field":
      return `field:${scope.chatId ?? scope.projectId ?? "-"}:${boundedKeyPart(scope.field)}`;
  }
}

/** Compose one message from its catalog entry; the caller supplies the clock. */
export function composeMessage<C extends MessageCode>(
  code: C,
  scope: MessageScope,
  params: CatalogParams[C],
  opts: MessageOptions | undefined,
  now: number,
): UserMessage {
  const entry = CATALOG[code] as CatalogEntry<CatalogParams[C]>;
  const needsAction = opts?.needsAction ?? entry.needsAction;
  return {
    key: opts?.key ?? `${code}:${scopeKey(scope)}`,
    code,
    scope,
    severity: opts?.severity ?? entry.severity,
    lifetime: entry.lifetime,
    text: entry.text(params),
    ...(opts?.detail === undefined ? {} : { detail: opts.detail }),
    ...(opts?.actions === undefined ? {} : { actions: opts.actions }),
    ...(needsAction === true ? { needsAction: true } : {}),
    dismissible: entry.dismissible,
    ...(opts?.episode === undefined ? {} : { episode: opts.episode }),
    ...(opts?.diagnosticRef === undefined ? {} : { diagnosticRef: opts.diagnosticRef }),
    createdAt: now,
    ...(opts?.count === undefined ? {} : { count: opts.count }),
    ...(opts?.anchor === undefined ? {} : { anchor: opts.anchor }),
    ...(opts?.silent === true ? { silent: true } : {}),
    ...(opts?.owner === undefined ? {} : { owner: opts.owner }),
  };
}
