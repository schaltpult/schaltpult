// The per-connection discovery release: the Agents session (slots, operations
// and retained statuses) and this connection's open-session overlay claims.
// One release path for close, unbind and supersede.

import type { AgentsSession } from "./agentsSession.js";

export type ConnectionStateRelease = {
  agentsSession: Pick<AgentsSession, "dispose">;
  loadOverlays: Map<string, string>;
  seenOpenInFlight: Set<string>;
};

/** Dispose the agents session, then drop this connection's overlay claims.
 * The caller supervises the returned dispose promise. */
export function releaseConnectionState(input: ConnectionStateRelease): Promise<void> {
  const { agentsSession, loadOverlays, seenOpenInFlight } = input;
  const disposed = agentsSession.dispose();
  loadOverlays.clear();
  seenOpenInFlight.clear();
  return disposed;
}
