// The place a client goes to when it leaves its project for another one. The web
// app hands it to its next document through storage, which is untrusted on read.

import { fieldsOf } from "../util/guards.js";
import type { KeyValueStore } from "./ports.js";

export const SWITCH_TARGET_KEY = "schaltpult.switchTarget";
const VERSION = 1;

export type SwitchTarget = {
  readonly projectId: string;
  /** Absent: the chat this client showed last in that project. */
  readonly chatId?: string;
  /** A subagent of `chatId`. */
  readonly childId?: string;
  /** Offer a new chat there. */
  readonly launcher?: true;
};

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** False when the store refuses: the next document would not know where to go. */
export function writeSwitchTarget(storage: KeyValueStore, target: SwitchTarget): boolean {
  try {
    storage.setItem(SWITCH_TARGET_KEY, JSON.stringify({ v: VERSION, ...target }));
    return true;
  } catch {
    return false;
  }
}

/** Drop the target so that a reload stays in the current project. */
export function clearSwitchTarget(storage: KeyValueStore): void {
  try {
    storage.removeItem(SWITCH_TARGET_KEY);
  } catch { /* storage is a hint only */ }
}

/** Read the target and forget it: it counts for one start only. */
export function takeSwitchTarget(storage: KeyValueStore): SwitchTarget | undefined {
  try {
    const raw = storage.getItem(SWITCH_TARGET_KEY);
    if (raw === null) return undefined;
    storage.removeItem(SWITCH_TARGET_KEY);
    const { v, projectId, chatId, childId, launcher } = fieldsOf(JSON.parse(raw));
    if (v !== VERSION || !isId(projectId)) return undefined;
    if (!isId(chatId)) return { projectId, ...(launcher === true ? { launcher } : {}) };
    return { projectId, chatId, ...(isId(childId) ? { childId } : {}) };
  } catch {
    return undefined;
  }
}
