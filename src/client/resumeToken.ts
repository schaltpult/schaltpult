// The only module that touches resume storage.
// It holds opaque resume tokens and pending action ids. Session storage is an
// untrusted hint: every read validates shape, every storage fault means absent.
import { isObjectLike } from "../util/guards.js";
import type { KeyValueStore } from "./ports.js";

export const RESUME_KEY = "schaltpult.resume";
export const PENDING_ACTIONS_KEY = "schaltpult.pendingActions";
/** Working cap: at most this many project tokens are retained. */
export const MAX_RESUME_PROJECTS = 16;
/** Working cap: at most this many unacknowledged action ids. */
export const MAX_PENDING_ACTIONS = 256;

export type StorageLike = KeyValueStore;

export type PendingAction = { projectId: string; chatId: string; actionId: string };

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const isProjectId = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isChatId = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isToken = (value: unknown): value is string => typeof value === "string" && TOKEN_PATTERN.test(value);
const isActionId = (value: unknown): value is string => typeof value === "string" && ACTION_ID_PATTERN.test(value);

type ResumeEntry = { projectId: string; token: string };

function readArray(storage: StorageLike, key: string): unknown[] {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeArray(storage: StorageLike, key: string, entries: readonly unknown[]): void {
  try {
    storage.setItem(key, JSON.stringify(entries));
  } catch {
    // Storage is a hint only: a denied/quota-failed write leaves a fresh context.
  }
}

function resumeEntries(storage: StorageLike): ResumeEntry[] {
  const entries: ResumeEntry[] = [];
  for (const entry of readArray(storage, RESUME_KEY)) {
    if (!isObjectLike(entry)) continue;
    const record = entry;
    if (!isProjectId(record.projectId) || !isToken(record.token)) continue;
    entries.push({ projectId: record.projectId, token: record.token });
  }
  return entries;
}

export function readResumeToken(storage: StorageLike, projectId: string): string | undefined {
  if (!isProjectId(projectId)) return undefined;
  return resumeEntries(storage).find((entry) => entry.projectId === projectId)?.token;
}

export function writeResumeToken(storage: StorageLike, projectId: string, token: string): void {
  if (!isProjectId(projectId) || !isToken(token)) return;
  const entries = resumeEntries(storage).filter((entry) => entry.projectId !== projectId);
  entries.push({ projectId, token });
  writeArray(storage, RESUME_KEY, entries.slice(-MAX_RESUME_PROJECTS));
}

function removeEntries<T>(storage: StorageLike, key: string, entries: readonly T[], drop: (entry: T) => boolean): void {
  writeArray(storage, key, entries.filter((entry) => !drop(entry)));
}

function pendingEntries(storage: StorageLike): PendingAction[] {
  const entries: PendingAction[] = [];
  for (const entry of readArray(storage, PENDING_ACTIONS_KEY)) {
    if (!isObjectLike(entry)) continue;
    const record = entry;
    if (!isProjectId(record.projectId) || !isChatId(record.chatId) || !isActionId(record.actionId)) continue;
    entries.push({ projectId: record.projectId, chatId: record.chatId, actionId: record.actionId });
  }
  return entries;
}

export function pendingActions(storage: StorageLike, projectId: string): PendingAction[] {
  if (!isProjectId(projectId)) return [];
  return pendingEntries(storage).filter((entry) => entry.projectId === projectId);
}

export function rememberPendingAction(storage: StorageLike, action: PendingAction): void {
  const { projectId, chatId, actionId } = action;
  if (!isProjectId(projectId) || !isChatId(chatId) || !isActionId(actionId)) return;
  const entries = pendingEntries(storage).filter((entry) => entry.actionId !== actionId);
  entries.push({ projectId, chatId, actionId });
  writeArray(storage, PENDING_ACTIONS_KEY, entries.slice(-MAX_PENDING_ACTIONS));
}

export function forgetPendingAction(storage: StorageLike, actionId: string): void {
  if (!isActionId(actionId)) return;
  removeEntries(storage, PENDING_ACTIONS_KEY, pendingEntries(storage), (entry) => entry.actionId === actionId);
}

/** `crypto.randomUUID` exists only in secure contexts; the documented
 * plain-HTTP `--host` mode is not one. `getRandomValues` is available there. */
function defaultRandomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * One cryptographically random action id per submission. A supplied id is
 * sanitized to the accepted alphabet; an empty result is a programming error.
 */
export function mintActionId(random: () => string = defaultRandomId): string {
  const actionId = random().replace(/[^A-Za-z0-9_-]/g, "");
  if (!isActionId(actionId)) throw new Error("mintActionId: random source yielded no usable id");
  return actionId;
}
