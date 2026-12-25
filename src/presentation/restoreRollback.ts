// A crash during a load or resume puts the transcript from before it back, without
// ops. Both hosts install that base once, on the state change that says so.

import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";

export type RestoreRollbackWatch = {
  /** Call for every state change of every chat; true = install a fresh snapshot now. */
  rolledBack(chatId: string, state: { lifecycle: LifecycleState; binding?: SessionBinding }): boolean;
};

export function createRestoreRollbackWatch(): RestoreRollbackWatch {
  const bindings = new Map<string, SessionBinding["state"] | undefined>();
  return {
    rolledBack(chatId, { lifecycle, binding }) {
      const before = bindings.get(chatId);
      if (lifecycle.phase === "closed") bindings.delete(chatId);
      else bindings.set(chatId, binding?.state);
      return lifecycle.phase === "crashed" && binding?.state === "failed-open" && before !== "failed-open";
    },
  };
}
