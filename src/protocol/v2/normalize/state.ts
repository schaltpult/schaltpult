// v2 foreground state: known states map onto the shared model; a custom
// discriminator keeps its payload for the child work-state view.

import type { NormalizedUpdate } from "../../normalized.js";
import { nonEmptyString } from "../../../util/guards.js";
import { drop, type V2Update } from "./patches.js";

export function foregroundState(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.state)) return drop();
  // The idle stop reason is lenient by spec: missing/null/non-string means no
  // stop reason; the state itself still applies. Unknown values stay as-is.
  const stopReason = typeof update.stopReason === "string" ? update.stopReason : undefined;
  const error = "error" in update ? update.error : undefined;
  const background = Array.isArray(update.background) ? update.background : undefined;
  const known = update.state === "running" || update.state === "idle"
    || update.state === "requires_action" || update.state === "unknown";
  // Open-enum rule: a custom discriminator keeps its payload for the child
  // work-state view (the known states carry their fields above).
  const { state: _state, sessionUpdate: _tag, ...statePayload } = update;
  return [{
    kind: "foregroundState",
    state: update.state,
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(background !== undefined ? { background } : {}),
    ...(known ? {} : { statePayload }),
  }];
}
