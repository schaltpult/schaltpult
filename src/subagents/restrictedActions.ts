// Restricted-action authorization at the host entry
// point. The command table (7C1) is the source of truth for which panel
// operations a child target may ever receive — cancel + request responses
// ONLY — consulted by validatePanelIntent's child-target branch and the child-cancel authorization function. Hiding buttons is not
// authorization: everything else dies at the validator, before any
// aggregate sees the intent.

import { CHILD_PERMITTED_COMMANDS } from "../protocol/commandTable.js";
import { isPlainObject } from "../util/guards.js";

/** Child-permitted panel operations (20-CONTEXT "Host Entry-Point
 * Authorization"): derived from the command table's child rows. Nothing else
 * may ever name a child target. */
export const CHILD_PERMITTED_OPERATIONS: ReadonlySet<string> = CHILD_PERMITTED_COMMANDS;

/** Native-only panel commands whose child shell names its own owner; their
 * rule matches the card's frozen owner exactly (no browser authority entry). */
const NATIVE_CHILD_OWNER_OPERATIONS: ReadonlySet<string> = new Set(["chat/url-open"]);

/** May a child-targeted intent carry this command at all? */
export function isChildPermittedOperation(command: string): boolean {
  return CHILD_PERMITTED_OPERATIONS.has(command) || NATIVE_CHILD_OWNER_OPERATIONS.has(command);
}

/** A recognized child target on an intent payload (the minimal target-shape
 * recognition — the payload contract the child view emits). Any non-empty string
 * `childId` names a child; length-bounded so the host never stores an
 * unbounded renderer string. */
export const MAX_CHILD_ID_LENGTH = 128;

export type ChildTarget = { childId: string };

export function childTargetOf(raw: unknown): ChildTarget | undefined {
  if (!isPlainObject(raw)) return undefined;
  const childId = raw.childId;
  if (typeof childId !== "string" || childId.length === 0 || childId.length > MAX_CHILD_ID_LENGTH) {
    return undefined;
  }
  return { childId };
}
