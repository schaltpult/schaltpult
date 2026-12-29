// Structured, versioned launch-tuple identity for consent records.
// Pure JSON encoding plus a SHA-256 digest of the agent definition's env:
// env key names are listed and env values are hashed, so values never appear
// in clear text. `protocol` stays outside the identity.

import { createHash } from "node:crypto";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { isObjectLike } from "../util/guards.js";

export const CONSENT_FORMAT_VERSION = 2;

export type ConsentIdentity = {
  v: typeof CONSENT_FORMAT_VERSION;
  agent: string;
  command: string;
  args: string[];
  envKeys: string[];
  envDigest: string;
};

/** The launch tuple that defines consent: the effective agent definition's command, args and own env. */
export type ConsentLaunchTuple = Pick<AgentDefinition, "command" | "args" | "env">;

/** The consent launch tuple copied out of an agent definition, with its own
 * args env containers. */
export function launchTupleOf(agentDefinition: ConsentLaunchTuple): ConsentLaunchTuple {
  return {
    command: agentDefinition.command,
    args: [...(agentDefinition.args ?? [])],
    ...(agentDefinition.env !== undefined ? { env: { ...agentDefinition.env } } : {}),
  };
}

const ENV_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function envIdentity(env: Record<string, string> | undefined): { keys: string[]; digest: string } {
  const pairs = Object.entries(env ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { keys: pairs.map(([key]) => key), digest: sha256Hex(JSON.stringify(pairs)) };
}

/** agent definition identity as a structured tuple; `undefined` args/`env` and `[]`/`{}` are the same agent definition. */
export function consentIdentity(agentName: string, launchTuple: ConsentLaunchTuple): ConsentIdentity {
  const env = envIdentity(launchTuple.env);
  return {
    v: CONSENT_FORMAT_VERSION,
    agent: agentName,
    command: launchTuple.command,
    args: [...(launchTuple.args ?? [])],
    envKeys: env.keys,
    envDigest: env.digest,
  };
}

/** Canonical JSON for a structured identity (no audit fields). */
export function encodeConsentRecord(identity: ConsentIdentity): string {
  return JSON.stringify({
    v: CONSENT_FORMAT_VERSION,
    agent: identity.agent,
    command: identity.command,
    args: [...identity.args],
    envKeys: [...identity.envKeys],
    envDigest: identity.envDigest,
  });
}

export function encodeConsentIdentity(agentName: string, launchTuple: ConsentLaunchTuple): string {
  return encodeConsentRecord(consentIdentity(agentName, launchTuple));
}

/**
 * Versioned tuple reader: trusted new-format entries only. Legacy ambiguous
 * fingerprint strings, v1 identities, unknown versions and corrupt shapes
 * yield `null` and confer no trust.
 */
export function parseTrustedIdentity(entry: unknown): ConsentIdentity | null {
  if (typeof entry !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(entry);
  } catch {
    return null;
  }
  if (!isObjectLike(parsed)) return null;
  const rec = parsed;
  if (rec.v !== CONSENT_FORMAT_VERSION) return null;
  if (typeof rec.agent !== "string" || typeof rec.command !== "string") return null;
  if (!Array.isArray(rec.args) || rec.args.some((a) => typeof a !== "string")) return null;
  if (!Array.isArray(rec.envKeys) || rec.envKeys.some((key) => typeof key !== "string")) return null;
  if (typeof rec.envDigest !== "string" || !ENV_DIGEST_PATTERN.test(rec.envDigest)) return null;
  return {
    v: CONSENT_FORMAT_VERSION,
    agent: rec.agent,
    command: rec.command,
    args: [...rec.args],
    envKeys: [...rec.envKeys],
    envDigest: rec.envDigest,
  };
}

/** Exact structural equality of two identity tuples. */
export function sameConsentIdentity(a: ConsentIdentity, b: ConsentIdentity): boolean {
  return a.agent === b.agent
    && a.command === b.command
    && a.args.length === b.args.length
    && a.args.every((v, i) => v === b.args[i])
    && a.envKeys.length === b.envKeys.length
    && a.envKeys.every((v, i) => v === b.envKeys[i])
    && a.envDigest === b.envDigest;
}
