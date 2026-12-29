// Shared product copy and derivations that browser specs assert or seed.
// Keep the sentence only here so a copy edit touches one module.
export const READY = "Ready";
export const RUNNING = "Running";
export const CANCEL_CURRENT_WORK = "Cancel current work";
export const STALE_ACTION_COPY =
  "That action is no longer available for this subagent. Open an ancestor to continue.";

export function designationFor(name: string): string {
  return `Subagent · ${name}`;
}
export const REQUEST_ONLY_COPY =
  "This request is still available, but this subagent's earlier work was not restored. Answer it here or open an ancestor.";
export const STAGING_COPY = "Restoring this conversation. This subagent's current work is not confirmed.";
