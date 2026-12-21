// The one host-built copy for the
// browser-only inline cancel confirmation. The renderer assigns these strings
// verbatim and never composes one. The native facts builder never attaches
// this fact, so the VSIX strip keeps its shipped single-activation control.
//
// No import of vscode, node:fs, node:path or any network module: pure
// browser-safe host module like its siblings in src/host/.

import type { ChildFactsView } from "../wire/protocol.js";

export type ChildCancelConfirmation = NonNullable<ChildFactsView["cancelConfirmation"]>;

const PROMPT = "Stop this subagent's current work?";
const CONFIRM = "Cancel work";
const KEEP = "Keep waiting";

const CONFIRMATION: ChildCancelConfirmation = Object.freeze({ prompt: PROMPT, confirm: CONFIRM, keep: KEEP });

/** The three §13.1 strings, literal and uncomposed. */
export function childCancelConfirmation(): ChildCancelConfirmation {
  return CONFIRMATION;
}
