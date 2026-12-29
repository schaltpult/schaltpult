// The host-message parser shared by the client feed and any future server-side
// validator. Pure: no DOM, no vscode. Lists every UserMessage field once.

import type {
  FieldRef,
  Lifetime,
  MessageAction,
  MessageAnchor,
  MessageCode,
  MessageScope,
  Severity,
  UserMessage,
} from "./model.js";
import { MAX_MESSAGE_KEY_LENGTH } from "./model.js";
import { CATALOG } from "./catalog.js";
import { isPlainObject } from "../util/guards.js";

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
export function parseHostUserMessage(raw: unknown): UserMessage | undefined {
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
