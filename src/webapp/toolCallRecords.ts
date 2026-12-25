// Page-side records of the displayed chat's tool items and permission-card
// locations, fed from the same frames the shared chat renderer consumes.
// Snapshots carry the full ChatItemView objects (child tool rows may carry a
// host-attached receiptCwd) and ops carry the patched ones. Pure lookups; no
// DOM, no transport.

import { isPlainObject } from "../util/guards.js";
import { permissionLocationsOf, toolCwdOf, toolLocationsOf, type ToolPathLocation } from "../files/toolPaths.js";

type ChatItem = Record<string, unknown>;

export type ToolCallRecords = {
  /** Observe one host frame (unknown shapes are ignored). */
  noteFrame(frame: Record<string, unknown>): void;
  /** The current items of one displayed scope (root when childId is absent). */
  itemsFor(chatId: string, childId: string | undefined): ChatItem[];
  toolLocation(chatId: string, childId: string | undefined, toolCallId: string, locationIndex: number): ToolPathLocation | undefined;
  /** A tool item's host-attached receipt-time cwd (absent when the item lacks one). */
  toolCwd(chatId: string, childId: string | undefined, toolCallId: string): string | undefined;
  permissionLocation(chatId: string, interactionId: string, index: number): ToolPathLocation | undefined;
  childCwd(chatId: string, childId: string): string | undefined;
  /** Drop every scope, child cwd and permission map keyed by one ended chat. */
  forgetChat(chatId: string): void;
};

const SEPARATOR = "\u0000";

function scopeKey(chatId: string, childId: string | undefined): string {
  return `${chatId}${SEPARATOR}${childId ?? ""}`;
}

function keyBelongsToChat(key: string, chatId: string): boolean {
  return key.startsWith(`${chatId}${SEPARATOR}`);
}

function idOf(value: unknown): string | undefined {
  if (!isPlainObject(value)) return undefined;
  return typeof value.id === "string" && value.id.length > 0 ? value.id : undefined;
}

export function createToolCallRecords(): ToolCallRecords {
  const scopes = new Map<string, Map<string, ChatItem>>();
  const childCwds = new Map<string, string>();
  const permissions = new Map<string, Map<string, ToolPathLocation[]>>();

  function toolItemOf(map: Map<string, ChatItem> | undefined, toolCallId: string): ChatItem | undefined {
    if (map === undefined) return undefined;
    for (const item of map.values()) {
      if (item.type === "tool" && item.toolCallId === toolCallId) return item;
    }
    return undefined;
  }

  function scopeMap(chatId: string, childId: string | undefined): Map<string, ChatItem> {
    const key = scopeKey(chatId, childId);
    let map = scopes.get(key);
    if (map === undefined) {
      map = new Map();
      scopes.set(key, map);
    }
    return map;
  }

  function setChildCwd(chatId: string, childId: string, value: unknown): void {
    const key = scopeKey(chatId, childId);
    if (typeof value === "string" && value.length > 0) childCwds.set(key, value);
    else childCwds.delete(key);
  }

  /** Keep only the displayed chat's root scope plus the displayed child's
   * scope and cwd, and the displayed chat's permission map. */
  function pruneToScope(chatId: string, childId: string | undefined): void {
    const rootKey = scopeKey(chatId, undefined);
    const childKey = childId === undefined ? undefined : scopeKey(chatId, childId);
    for (const key of [...scopes.keys()]) {
      if (key !== rootKey && key !== childKey) scopes.delete(key);
    }
    for (const key of [...childCwds.keys()]) {
      if (key !== childKey) childCwds.delete(key);
    }
    for (const key of [...permissions.keys()]) {
      if (key !== chatId) permissions.delete(key);
    }
  }

  function noteSnapshot(frame: Record<string, unknown>): void {
    const chatId = frame.chatId;
    if (typeof chatId !== "string" || chatId.length === 0) return;
    const childId = typeof frame.childId === "string" ? frame.childId : undefined;
    const items = frame.items;
    if (!Array.isArray(items)) return;
    const map = new Map<string, ChatItem>();
    for (const item of items) {
      const id = idOf(item);
      if (id !== undefined && isPlainObject(item)) map.set(id, item);
    }
    scopes.set(scopeKey(chatId, childId), map);
  }

  function noteOp(frame: Record<string, unknown>): void {
    const chatId = frame.chatId;
    if (typeof chatId !== "string" || chatId.length === 0) return;
    const childId = typeof frame.childId === "string" ? frame.childId : undefined;
    const op = frame.op;
    if (!isPlainObject(op)) return;
    const map = scopeMap(chatId, childId);
    if (op.kind === "append") {
      const item = op.item;
      const id = idOf(item);
      if (id !== undefined && isPlainObject(item)) map.set(id, item);
      return;
    }
    if (typeof op.id !== "string" || op.id.length === 0) return;
    if (op.kind === "remove") {
      map.delete(op.id);
      return;
    }
    if (op.kind === "patch") {
      const existing = map.get(op.id);
      if (existing === undefined || !isPlainObject(op.patch)) return;
      const merged: ChatItem = typeof op.patch.type === "string"
        ? { ...op.patch, id: op.id }
        : { ...existing, ...op.patch };
      // A later patch never retargets an earlier tool call's receipt cwd.
      const kept = toolCwdOf(existing) ?? toolCwdOf(op.patch);
      if (kept === undefined) delete merged.receiptCwd;
      else merged.receiptCwd = kept;
      map.set(op.id, merged);
    }
  }

  function noteView(frame: Record<string, unknown>): void {
    const chatId = frame.chatId;
    if (typeof chatId !== "string" || chatId.length === 0) return;
    if (frame.view === "show-chat") {
      // A root presentation retains only this chat's root scope and resets it;
      // every other chat and this chat's child scopes are no longer displayed.
      pruneToScope(chatId, undefined);
      scopes.set(scopeKey(chatId, undefined), new Map());
      return;
    }
    if (frame.view === "show-child") {
      const childId = frame.childId;
      if (typeof childId !== "string" || childId.length === 0) return;
      // Keep the displayed root scope plus the displayed child's scope.
      pruneToScope(chatId, childId);
      scopes.set(scopeKey(chatId, childId), new Map());
      const dirs = frame.dirs;
      const cwd = isPlainObject(dirs) && typeof dirs.cwd === "string" && dirs.cwd.length > 0
        ? dirs.cwd
        : typeof frame.cwd === "string" ? frame.cwd : undefined;
      setChildCwd(chatId, childId, cwd);
    }
  }

  function noteChildFacts(frame: Record<string, unknown>): void {
    const chatId = frame.chatId;
    const childId = frame.childId;
    if (typeof chatId !== "string" || typeof childId !== "string") return;
    const dirs = frame.dirs;
    setChildCwd(chatId, childId, isPlainObject(dirs) ? dirs.cwd : undefined);
  }

  function noteInteractions(frame: Record<string, unknown>): void {
    const chatId = frame.chatId;
    if (typeof chatId !== "string" || chatId.length === 0) return;
    const next = new Map<string, ToolPathLocation[]>();
    const recordCard = (raw: unknown): void => {
      if (!isPlainObject(raw)) return;
      const interactionId = raw.interactionId;
      if (typeof interactionId !== "string" || interactionId.length === 0) return;
      const locations = permissionLocationsOf(raw);
      if (locations.length > 0) next.set(interactionId, locations);
    };
    if (Array.isArray(frame.interactions)) {
      for (const card of frame.interactions) {
        if (isPlainObject(card) && card.kind === "permission") recordCard(card);
      }
    }
    if (Array.isArray(frame.settled)) {
      for (const card of frame.settled) recordCard(card);
    }
    permissions.set(chatId, next);
  }

  return {
    noteFrame(frame) {
      switch (frame.t) {
        case "snapshot": noteSnapshot(frame); break;
        case "op": noteOp(frame); break;
        case "view": noteView(frame); break;
        case "child-facts": noteChildFacts(frame); break;
        case "interactions": noteInteractions(frame); break;
        default: break;
      }
    },
    itemsFor(chatId, childId) {
      return [...(scopes.get(scopeKey(chatId, childId))?.values() ?? [])];
    },
    toolLocation(chatId, childId, toolCallId, locationIndex) {
      if (!Number.isInteger(locationIndex) || locationIndex < 0) return undefined;
      const item = toolItemOf(scopes.get(scopeKey(chatId, childId)), toolCallId);
      return item === undefined ? undefined : toolLocationsOf(item)[locationIndex];
    },
    toolCwd(chatId, childId, toolCallId) {
      // Receipt cwds belong to child scope only; root rows resolve against the project.
      if (childId === undefined) return undefined;
      const item = toolItemOf(scopes.get(scopeKey(chatId, childId)), toolCallId);
      return item === undefined ? undefined : toolCwdOf(item);
    },
    permissionLocation(chatId, interactionId, index) {
      if (!Number.isInteger(index) || index < 0) return undefined;
      const locations = permissions.get(chatId)?.get(interactionId);
      return locations?.[index];
    },
    childCwd(chatId, childId) {
      return childCwds.get(scopeKey(chatId, childId));
    },
    forgetChat(chatId) {
      if (chatId.length === 0) return;
      for (const key of [...scopes.keys()]) {
        if (keyBelongsToChat(key, chatId)) scopes.delete(key);
      }
      for (const key of [...childCwds.keys()]) {
        if (keyBelongsToChat(key, chatId)) childCwds.delete(key);
      }
      permissions.delete(chatId);
    },
  };
}
