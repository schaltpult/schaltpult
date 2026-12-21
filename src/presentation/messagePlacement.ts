// Pure placement rules for the message bar (proposal 3.5 and 3.7).

import { SEVERITY_RANK, compareForLine } from "../messages/model.js";
import type { FieldRef, UserMessage } from "../messages/model.js";

/** What the surface currently shows; an absent id means nothing is in view. */
export type BarView = { projectId?: string; chatId?: string; childId?: string };

/** Display names for scopes outside the current view. */
export type ScopeNames = {
  project(projectId: string): string;
  chat(chatId: string): string;
  child(chatId: string, childId: string): string;
  field(field: FieldRef): string;
};

export const TRANSIENT_MS = 15000;

export type MessageCounts = { error: number; warning: number; info: number };

export function scopeLabel(message: UserMessage, view: BarView, names: ScopeNames): string | undefined {
  const scope = message.scope;
  switch (scope.kind) {
    case "app":
      return "App";
    case "project":
      return `Project ${names.project(scope.projectId)}`;
    case "chat":
      if (scope.chatId !== view.chatId) return `Chat ${names.chat(scope.chatId)}`;
      if (scope.childId === undefined || scope.childId === view.childId) return undefined;
      return `Subagent ${names.child(scope.chatId, scope.childId)}`;
    case "field":
      return names.field(scope.field);
  }
}

/** sticky and record stay true; a transient expires and success is never current. */
export function isCurrentEntry(message: UserMessage): boolean {
  return message.severity !== "success" && (message.lifetime === "sticky" || message.lifetime === "record");
}

/** Other chats reach the line only when they need action. */
export function mayTakeLine(message: UserMessage, view: BarView): boolean {
  const scope = message.scope;
  switch (scope.kind) {
    case "app":
      return true;
    case "project":
      // Proposal 3.5: only the current project's messages take the line.
      return (view.projectId === undefined || scope.projectId === view.projectId) || message.needsAction === true;
    case "field": {
      // A field of another chat or project is listed, never on the line.
      const otherChat = scope.chatId !== undefined && scope.chatId !== view.chatId;
      const otherProject = scope.projectId !== undefined && view.projectId !== undefined && scope.projectId !== view.projectId;
      return !(otherChat || otherProject) || message.needsAction === true;
    }
    case "chat": {
      const inView = scope.chatId === view.chatId && (scope.childId === undefined || scope.childId === view.childId);
      return inView || message.needsAction === true;
    }
  }
}

export function selectLine(entries: readonly UserMessage[], now: number, view: BarView): UserMessage | undefined {
  const eligible = entries.filter((entry) => mayTakeLine(entry, view));
  const topCurrent = eligible.filter(isCurrentEntry).sort(compareForLine)[0];

  let transient: UserMessage | undefined;
  for (const entry of eligible) {
    if (entry.lifetime !== "transient" || entry.createdAt + TRANSIENT_MS <= now) continue;
    if (topCurrent !== undefined && SEVERITY_RANK[entry.severity] < SEVERITY_RANK[topCurrent.severity]) continue;
    if (transient === undefined || entry.createdAt > transient.createdAt) transient = entry;
  }
  return transient ?? topCurrent;
}

/** Severity counts over current entries of all scopes; success is not counted. */
export function counts(entries: readonly UserMessage[]): MessageCounts {
  const result: MessageCounts = { error: 0, warning: 0, info: 0 };
  for (const entry of entries) {
    if (!isCurrentEntry(entry)) continue;
    if (entry.severity === "error" || entry.severity === "warning" || entry.severity === "info") result[entry.severity] += 1;
  }
  return result;
}
