// ONE typed host authority for opening a session row. Both the
// native schaltpult.openSession command and the Agents webview action call this, so
// the semantic current-host gate always runs BEFORE focus, history lookup or
// process creation. A stale/forged tuple returns false and performs nothing.

import type { OpenSessionRef } from "../sessionTree/model.js";
import { openSessionOutcomeEffects, type OpenSessionMessageKey } from "../sessionTree/openSession.js";

export type OpenSessionActionDeps = {
  /** Current-host authorization (historyDiscoveryCoordinator.openSessionAllowed). */
  allowed(ref: OpenSessionRef): boolean;
  /** Downstream effect — reachable only after `allowed` returned true. */
  focus(ref: OpenSessionRef): void;
  /** The shared refusal sentence when the current-host gate refuses a stale tuple. */
  notify?(key: OpenSessionMessageKey): void;
};

/** Returns true when the ref was authorized and the focus effect started. */
export function createOpenSessionAction(
  deps: OpenSessionActionDeps,
): (ref: OpenSessionRef) => boolean {
  return (ref) => {
    if (!deps.allowed(ref)) {
      const key = openSessionOutcomeEffects({ kind: "refusal", reason: "stale" }).noticeKey;
      if (key !== undefined) deps.notify?.(key);
      return false;
    }
    deps.focus(ref);
    return true;
  };
}
