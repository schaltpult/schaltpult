// The ONE typed identity a discovery operation carries from
// intent to rendered row. Layers must never reconstruct ownership from a
// current global folder — every event, result and action argument carries the
// full target it was created under.

import type { AgentDefinition } from "../connection/spawnTypes.js";

/** Stable fingerprint of the spawn agent definition (command + args). */
export type LaunchIdentity = string;

export function launchIdentityOf(launchTuple: Pick<AgentDefinition, "command" | "args">): LaunchIdentity {
  return `${launchTuple.command}\u0000${JSON.stringify(launchTuple.args ?? [])}`;
}

/** Immutable identity of one listing operation: folder, generation and
 * agent definition all participate — any change revokes applicability of older data. */
export type DiscoveryTarget = {
  readonly agentName: string;
  readonly cwd: string;
  /** Bumped by the history coordinator on every effective-folder transition. */
  readonly generation: number;
  readonly launchIdentity: LaunchIdentity;
};

export function sameDiscoveryTarget(a: DiscoveryTarget, b: DiscoveryTarget): boolean {
  return a.agentName === b.agentName
    && a.cwd === b.cwd
    && a.generation === b.generation
    && a.launchIdentity === b.launchIdentity;
}
