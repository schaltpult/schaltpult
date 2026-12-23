// Renderer side of the host MessageCenter (messages refactor 3A). Browser-safe:
// no DOM, no vscode. Feeds `message/set`, `message/clear` and `messages` frames
// into a message bar next to the client adapter's own entries, and remembers
// which keys the host owns so a snapshot replaces exactly those.

import type { MessageSurface } from "./ports.js";
import type {
  FieldRef,
  Lifetime,
  MessageAction,
  MessageAnchor,
  MessageCode,
  MessageScope,
  Severity,
  UserMessage,
} from "../messages/model.js";
import { MAX_MESSAGE_KEY_LENGTH } from "../messages/model.js";
import { CATALOG } from "../messages/catalog.js";
import { isPlainObject } from "../util/guards.js";

export type HostMessageFeed = {
  /** Apply one host frame; false when the frame is not a message frame. */
  apply(frame: unknown): boolean;
  /** Withdraw everything the host raised (the connection is gone). */
  reset(): void;
  /** The keys the host currently owns in the bar. */
  keys(): ReadonlySet<string>;
};

const SEVERITIES: ReadonlySet<string> = new Set<Severity>(["info", "success", "warning", "error"]);
const LIFETIMES: ReadonlySet<string> = new Set<Lifetime>(["record", "sticky", "transient"]);

function isSeverity(value: unknown): value is Severity {
  return typeof value === "string" && SEVERITIES.has(value);
}

function isLifetime(value: unknown): value is Lifetime {
  return typeof value === "string" && LIFETIMES.has(value);
}

function isMessageCode(value: unknown): value is MessageCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CATALOG, value);
}

function isFieldRef(value: unknown): value is FieldRef {
  return value === "composer"
    || (typeof value === "string" && (value.startsWith("option:") || value.startsWith("attachment:") || value.startsWith("setting:")));
}

function acceptScope(scope: unknown): MessageScope | undefined {
  if (!isPlainObject(scope) || typeof scope.kind !== "string") return undefined;
  switch (scope.kind) {
    case "app":
      return { kind: "app" };
    case "project":
      return typeof scope.projectId === "string" ? { kind: "project", projectId: scope.projectId } : undefined;
    case "chat":
      if (typeof scope.chatId !== "string") return undefined;
      if (scope.childId !== undefined && typeof scope.childId !== "string") return undefined;
      return {
        kind: "chat",
        chatId: scope.chatId,
        ...(scope.childId === undefined ? {} : { childId: scope.childId }),
      };
    case "field":
      if (!isFieldRef(scope.field)) return undefined;
      if (scope.chatId !== undefined && typeof scope.chatId !== "string") return undefined;
      if (scope.projectId !== undefined && typeof scope.projectId !== "string") return undefined;
      return {
        kind: "field",
        field: scope.field,
        ...(scope.chatId === undefined ? {} : { chatId: scope.chatId }),
        ...(scope.projectId === undefined ? {} : { projectId: scope.projectId }),
      };
    default:
      return undefined;
  }
}

function acceptActions(raw: unknown): MessageAction[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const actions: MessageAction[] = [];
  for (const item of raw) {
    if (!isPlainObject(item) || typeof item.id !== "string" || typeof item.label !== "string") return undefined;
    actions.push({ id: item.id, label: item.label });
  }
  return actions;
}

function acceptAnchor(raw: unknown): MessageAnchor | undefined {
  if (!isPlainObject(raw) || typeof raw.kind !== "string") return undefined;
  switch (raw.kind) {
    case "timeline":
      return typeof raw.rowId === "string" ? { kind: "timeline", rowId: raw.rowId } : undefined;
    case "card":
      return typeof raw.cardId === "string" ? { kind: "card", cardId: raw.cardId } : undefined;
    case "field":
      return isFieldRef(raw.field) ? { kind: "field", field: raw.field } : undefined;
    default:
      return undefined;
  }
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A host message the bar may show, or undefined for a malformed one. The host
 * stamp is forced: whatever arrives here is host-owned. */
export function acceptHostMessage(raw: unknown): UserMessage | undefined {
  if (!isPlainObject(raw)) return undefined;
  const { key, code, scope, severity, lifetime, text, createdAt } = raw;
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_MESSAGE_KEY_LENGTH) return undefined;
  if (!isMessageCode(code)) return undefined;
  const acceptedScope = acceptScope(scope);
  if (acceptedScope === undefined) return undefined;
  if (!isSeverity(severity)) return undefined;
  if (!isLifetime(lifetime)) return undefined;
  if (typeof text !== "string" || !finiteNumber(createdAt)) return undefined;
  if (typeof raw.dismissible !== "boolean") return undefined;
  const optional: {
    detail?: string;
    actions?: MessageAction[];
    needsAction?: boolean;
    episode?: number;
    diagnosticRef?: number;
    count?: number;
    anchor?: MessageAnchor;
    silent?: boolean;
  } = {};
  if (raw.detail !== undefined) {
    if (typeof raw.detail !== "string") return undefined;
    optional.detail = raw.detail;
  }
  if (raw.actions !== undefined) {
    const actions = acceptActions(raw.actions);
    if (actions === undefined) return undefined;
    optional.actions = actions;
  }
  if (raw.needsAction !== undefined) {
    if (typeof raw.needsAction !== "boolean") return undefined;
    optional.needsAction = raw.needsAction;
  }
  if (raw.episode !== undefined) {
    if (!finiteNumber(raw.episode)) return undefined;
    optional.episode = raw.episode;
  }
  if (raw.diagnosticRef !== undefined) {
    if (!finiteNumber(raw.diagnosticRef)) return undefined;
    optional.diagnosticRef = raw.diagnosticRef;
  }
  if (raw.count !== undefined) {
    if (!finiteNumber(raw.count)) return undefined;
    optional.count = raw.count;
  }
  if (raw.anchor !== undefined) {
    const anchor = acceptAnchor(raw.anchor);
    if (anchor === undefined) return undefined;
    optional.anchor = anchor;
  }
  if (raw.silent !== undefined) {
    if (typeof raw.silent !== "boolean") return undefined;
    optional.silent = raw.silent;
  }
  if (raw.owner !== undefined && raw.owner !== "host") return undefined;
  return {
    key,
    code,
    scope: acceptedScope,
    severity,
    lifetime,
    text,
    ...optional,
    dismissible: raw.dismissible,
    createdAt,
    owner: "host",
  };
}

/**
 * `receivedAt`: the browser's own clock. A transient lives for a span measured on the
 * bar's clock, so its start is the moment it arrived here, not the host's `createdAt`
 * (the server may be another machine with a skewed clock). Absent: the host stamp stays.
 */
export function createHostMessageFeed(
  bar: Pick<MessageSurface, "set" | "clear">,
  receivedAt?: () => number,
): HostMessageFeed {
  const owned = new Set<string>();
  /** Records live in the timeline: the host never lists them in a snapshot, so a snapshot keeps them. */
  const records = new Set<string>();

  function set(incoming: UserMessage): void {
    const message = receivedAt !== undefined && incoming.lifetime === "transient"
      ? { ...incoming, createdAt: receivedAt() }
      : incoming;
    owned.add(message.key);
    if (message.lifetime === "record") records.add(message.key);
    else records.delete(message.key);
    bar.set(message);
  }

  function clear(key: string): void {
    records.delete(key);
    if (!owned.delete(key)) return;
    bar.clear(key);
  }

  return {
    apply(frame) {
      if (!isPlainObject(frame)) return false;
      switch (frame.t) {
        case "message/set": {
          const message = acceptHostMessage(frame.message);
          if (message !== undefined) set(message);
          return true;
        }
        case "message/clear": {
          if (typeof frame.key === "string") clear(frame.key);
          return true;
        }
        case "messages": {
          const list = Array.isArray(frame.list) ? frame.list : [];
          const next = new Map<string, UserMessage>();
          for (const item of list) {
            const message = acceptHostMessage(item);
            if (message !== undefined) next.set(message.key, message);
          }
          for (const key of [...owned]) if (!next.has(key) && !records.has(key)) clear(key);
          // A snapshot rehydrates: what it lists was announced when it was raised, so a
          // reload, a reconnect or a re-shown panel never repeats it.
          for (const message of next.values()) set(owned.has(message.key) ? message : { ...message, silent: true });
          return true;
        }
        default:
          return false;
      }
    },
    reset() {
      for (const key of [...owned]) clear(key);
    },
    keys: () => owned,
  };
}
