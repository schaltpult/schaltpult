// The one host-built copy for the
// browser-only inline cancel confirmation. The renderer assigns these strings
// verbatim and never composes one. The native facts builder never attaches
// this fact, so the VSIX strip keeps its shipped single-activation control.
//
// No import of vscode, node:fs, node:path or any network module: pure
// browser-safe host module like its siblings in src/host/.

import type { ChildFactsView } from "../wire/protocol.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";

type ChildCancelConfirmation = NonNullable<ChildFactsView["cancelConfirmation"]>;

const CONFIRMATION: ChildCancelConfirmation = Object.freeze({
  prompt: COMMAND_COPY["child.stop"].question,
  confirm: COMMAND_COPY["child.stop"].confirm,
  keep: COMMAND_COPY["child.stop"].cancel,
});

/** The three §13.1 strings, literal and uncomposed. */
export function childCancelConfirmation(): ChildCancelConfirmation {
  return CONFIRMATION;
}
