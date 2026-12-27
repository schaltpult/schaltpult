// The ONE typed identity a discovery operation carries from
// intent to rendered row. Layers must never reconstruct ownership from a
// current global folder — every event, result and action argument carries the
// full target it was created under.

import { encodeConsentIdentity, type ConsentLaunchTuple } from "../storage/consentIdentity.js";

/** Stable fingerprint of the spawn agent definition (command, args and
 * env: another account can be only an env value). Env values are hashed. */
export type LaunchIdentity = string;

export function launchIdentityOf(launchTuple: ConsentLaunchTuple): LaunchIdentity {
  // The agent's name is a field of its own in `DiscoveryTarget`.
  return encodeConsentIdentity("", launchTuple);
}

/** Immutable identity of one listing operation: folder, generation and
 * launch all participate — any change revokes applicability of older data. */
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
