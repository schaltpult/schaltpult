// Agent catalog read from the `schaltpult.agents` setting.
// Pure module: callers pass the already-read configuration value.

import { parseAgentDefinition } from "./agentDefinitionParse.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { isPlainObject } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";

export type CatalogEntry = {
  /** The setting key — agent definition identity for consent + overrides. */
  name: string;
  agentDefinition: AgentDefinition;
  /** The standalone layer that defines the entry; native catalogs omit it. */
  scope?: AgentDefinitionScope;
};

/** The two standalone layers, highest precedence last. */
export type AgentDefinitionScope = "global" | "project";

export type AgentDefinitionLayer = {
  agentDefinition: AgentDefinition;
  /** Content hash of this layer's own entry (never merged upward). */
  revision: string;
};

export type EffectiveAgentDefinition = {
  name: string;
  /** The layer that defines the effective value. */
  scope: AgentDefinitionScope;
  /** Whole agent definition from the defining layer; env is carried verbatim. */
  agentDefinition: AgentDefinition;
  entryRevision: string;
  /** Every layer that defines this name, for the expandable view. */
  layers: { global?: AgentDefinitionLayer; project?: AgentDefinitionLayer };
};

type ResolveAgentDefinitionsInput = {
  global: Readonly<Record<string, AgentDefinition>>;
  project: Readonly<Record<string, AgentDefinition>>;
};

type CatalogConfig = {
  /** Raw value of `schaltpult.agents` (name → agent definition object), as read from settings. */
  agents?: unknown;
};

/**
 * Reads user `schaltpult.agents` entries:
 * - an entry with a string `command` is included;
 * - malformed values (non-objects, or objects without a string `command`)
 *   are skipped with a log line — never a crash.
 * Returns entries sorted by name for the welcome view.
 */
export function getCatalog(
  config: CatalogConfig,
  log: Log = noopLog,
): CatalogEntry[] {
  const merged: Record<string, AgentDefinition> = Object.create(null) as Record<string, AgentDefinition>;

  const agents = isPlainObject(config.agents) ? config.agents : {};
  for (const [name, value] of Object.entries(agents)) {
    const parsed = parseAgentDefinition(value, {
      order: ["protocol", "command", "args", "env", "displayName", "hiddenOptions"],
      coerceArgs: true,
      lenientOptional: true,
    });
    if (!parsed.ok) {
      if (parsed.fault.field === "entry") {
        log.warn(`catalog: skipping malformed schaltpult.agents entry "${name}" (not an object)`);
        continue;
      }
      if (parsed.fault.field === "protocol") {
        log.warn(`catalog: skipping schaltpult.agents entry "${name}" (protocol must be "v1", "v2" or "auto")`);
        continue;
      }
      log.warn(`catalog: skipping schaltpult.agents entry "${name}" (missing string "command")`);
      continue;
    }
    merged[name] = parsed.value;
  }

  return Object.keys(merged)
    .sort()
    .map((name) => ({ name, agentDefinition: merged[name] }));
}

/** Whole-agent-definition copy: args and env are fresh; undefined fields stay omitted. */
export function cloneAgentDefinition(agentDefinition: AgentDefinition): AgentDefinition {
  return {
    command: agentDefinition.command,
    ...(agentDefinition.args !== undefined ? { args: [...agentDefinition.args] } : {}),
    ...(agentDefinition.env !== undefined ? { env: { ...agentDefinition.env } } : {}),
    ...(agentDefinition.displayName !== undefined ? { displayName: agentDefinition.displayName } : {}),
    ...(agentDefinition.protocol !== undefined ? { protocol: agentDefinition.protocol } : {}),
    ...(agentDefinition.hiddenOptions !== undefined ? { hiddenOptions: [...agentDefinition.hiddenOptions] } : {}),
  };
}

/**
 * Canonical content form for an entry revision. Args keep
 * their order byte-for-byte; env keys are sorted so a hand-edited key order
 * never changes the hash. `undefined` args and `[]` stay distinct.
 */
function canonicalAgentDefinition(name: string, agentDefinition: AgentDefinition): string {
  const env = agentDefinition.env === undefined
    ? undefined
    : Object.keys(agentDefinition.env).sort().reduce<Record<string, string>>((acc, key) => {
        acc[key] = agentDefinition.env![key];
        return acc;
      }, Object.create(null) as Record<string, string>);
  return JSON.stringify({
    name,
    agentDefinition: {
      command: agentDefinition.command,
      ...(agentDefinition.args !== undefined ? { args: [...agentDefinition.args] } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(agentDefinition.displayName !== undefined ? { displayName: agentDefinition.displayName } : {}),
      ...(agentDefinition.protocol !== undefined ? { protocol: agentDefinition.protocol } : {}),
      ...(agentDefinition.hiddenOptions !== undefined ? { hiddenOptions: [...agentDefinition.hiddenOptions] } : {}),
    },
  });
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** Browser-safe SHA-256 (no node imports): revisions are content-derived. */
function sha256Hex(text: string): string {
  const message = new TextEncoder().encode(text);
  const paddedLength = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = message.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = hash[0], b = hash[1], c = hash[2], d = hash[3];
    let e = hash[4], f = hash[5], g = hash[6], h = hash[7];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }
  return [...hash].map(value => value.toString(16).padStart(8, "0")).join("");
}

/** Content-derived entry revision — no envelope, ABA is accepted. */
export function agentDefinitionEntryRevision(name: string, agentDefinition: AgentDefinition): string {
  return sha256Hex(canonicalAgentDefinition(name, agentDefinition));
}

function layerOf(
  map: Readonly<Record<string, AgentDefinition>>,
  name: string,
): AgentDefinitionLayer | undefined {
  if (!Object.prototype.hasOwnProperty.call(map, name)) return undefined;
  const agentDefinition = cloneAgentDefinition(map[name]);
  return { agentDefinition, revision: agentDefinitionEntryRevision(name, agentDefinition) };
}

/**
 * Pure global → project resolution. Whole-agent definition replacement per
 * layer — a higher layer never inherits a lower layer's
 * displayName/env/args. Names present only in a lower layer stay listed, and
 * the effective list is name-sorted regardless of defining layer.
 */
export function resolveEffectiveAgentDefinitions(input: ResolveAgentDefinitionsInput): EffectiveAgentDefinition[] {
  const names = new Set([
    ...Object.keys(input.global),
    ...Object.keys(input.project),
  ]);
  return [...names].sort().map(name => {
    const global = layerOf(input.global, name);
    const project = layerOf(input.project, name);
    const defining = project ?? global!;
    return {
      name,
      scope: project !== undefined ? "project" : "global",
      agentDefinition: cloneAgentDefinition(defining.agentDefinition),
      entryRevision: defining.revision,
      layers: {
        ...(global !== undefined ? { global } : {}),
        ...(project !== undefined ? { project } : {}),
      },
    };
  });
}

/**
 * The ordinary catalog projection. Env values are the authorized
 * management surface only and never enter this least-privilege view.
 */
export function toCatalogEntry(entry: EffectiveAgentDefinition): CatalogEntry {
  return {
    name: entry.name,
    agentDefinition: {
      command: entry.agentDefinition.command,
      ...(entry.agentDefinition.args !== undefined ? { args: [...entry.agentDefinition.args] } : {}),
      ...(entry.agentDefinition.displayName !== undefined ? { displayName: entry.agentDefinition.displayName } : {}),
      ...(entry.agentDefinition.hiddenOptions !== undefined ? { hiddenOptions: [...entry.agentDefinition.hiddenOptions] } : {}),
    },
  };
}

/** One catalog entry by its setting-key name. */
export function entryFor(catalog: readonly CatalogEntry[], name: string): CatalogEntry | undefined {
  return catalog.find(entry => entry.name === name);
}

/** The display name of the named catalog agent; the name itself when unknown. */
export function agentDisplayName(catalog: readonly CatalogEntry[], name: string): string {
  return entryFor(catalog, name)?.agentDefinition.displayName ?? name;
}

/** The agent's configured hidden session-option ids from the live catalog. */
export function hiddenOptionsForAgent(
  catalog: readonly CatalogEntry[],
  agentName: string | undefined,
): readonly string[] | undefined {
  if (agentName === undefined) return undefined;
  return entryFor(catalog, agentName)?.agentDefinition.hiddenOptions;
}
