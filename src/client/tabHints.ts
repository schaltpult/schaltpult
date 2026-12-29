// The refresh-restore hints a tab leaves in sessionStorage. They are untrusted
// on read: only string fields with the expected names survive; a storage fault
// reads as absent and drops writes silently.

import type { KeyValueStore } from "./ports.js";
import { isObjectLike } from "../util/guards.js";

export const LAST_CHAT_KEY = "schaltpult.lastChat";
export const LAST_PROJECT_KEY = "schaltpult.lastProject";

/** What a previous page load knew about the project it showed. */
export type ProjectHint = {
  projectId?: string;
  canonicalDir?: string;
};

/** What a previous page load knew about the chat it showed. */
export type ChatHint = ProjectHint & {
  chatId?: string;
};

function readHintRecord(storage: KeyValueStore, key: string): Record<string, unknown> | undefined {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return isObjectLike(parsed) ? parsed : {};
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

export function readProjectHint(storage: KeyValueStore, key: string = LAST_PROJECT_KEY): ProjectHint | undefined {
  const record = readHintRecord(storage, key);
  if (record === undefined) return undefined;
  const projectId = stringField(record, "projectId");
  const canonicalDir = stringField(record, "canonicalDir");
  return {
    ...(projectId === undefined ? {} : { projectId }),
    ...(canonicalDir === undefined ? {} : { canonicalDir }),
  };
}

export function writeProjectHint(
  storage: KeyValueStore,
  hint: { projectId: string; canonicalDir: string },
  key: string = LAST_PROJECT_KEY,
): void {
  try {
    storage.setItem(key, JSON.stringify({ projectId: hint.projectId, canonicalDir: hint.canonicalDir }));
  } catch { /* storage is a hint only */ }
}

export function clearProjectHint(storage: KeyValueStore, key: string = LAST_PROJECT_KEY): void {
  try {
    storage.removeItem(key);
  } catch { /* storage is a hint only */ }
}

export function readChatHint(storage: KeyValueStore, key: string = LAST_CHAT_KEY): ChatHint | undefined {
  const record = readHintRecord(storage, key);
  if (record === undefined) return undefined;
  const projectId = stringField(record, "projectId");
  const canonicalDir = stringField(record, "canonicalDir");
  const chatId = stringField(record, "chatId");
  return {
    ...(projectId === undefined ? {} : { projectId }),
    ...(canonicalDir === undefined ? {} : { canonicalDir }),
    ...(chatId === undefined ? {} : { chatId }),
  };
}

export function writeChatHint(
  storage: KeyValueStore,
  hint: { projectId: string; canonicalDir: string; chatId: string },
  key: string = LAST_CHAT_KEY,
): void {
  try {
    storage.setItem(key, JSON.stringify({
      projectId: hint.projectId,
      canonicalDir: hint.canonicalDir,
      chatId: hint.chatId,
    }));
  } catch { /* storage is a hint only */ }
}

export function clearChatHint(storage: KeyValueStore, key: string = LAST_CHAT_KEY): void {
  try {
    storage.removeItem(key);
  } catch { /* storage is a hint only */ }
}
