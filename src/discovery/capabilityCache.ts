// Persisted per-agent session-capability cache over
// workspaceState. Knowledge of sessionList/loadSession/sessionResume comes
// only from successful initialize results (never a probe spawn); a fresh
// contradicting initialize overwrites immediately — no staleness persists.
// V8 also stores the negotiated protocol version per agent definition
// fingerprint; version 1 payloads read as "no version known".
// vscode-free: everything routes through WorkspaceStateLike.

import type { WorkspaceStateLike } from "./consent.js";
import type { PeerCapabilities } from "../connection/initializeTypes.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { NegotiatedProtocolRecord, ProtocolVersionCache } from "../protocol/negotiate.js";
import { createAgentsEntryCache } from "../storage/agentsEntryCache.js";
import { cloneDictionary, getOwnValue, readValidatedDictionary, setOwnValue } from "../storage/dictionary.js";
import type { Latchable } from "../storage/versionedWriter.js";
import { isObjectLike } from "../util/guards.js";
import type { Log } from "../util/log.js";

export const CAPABILITY_CACHE_STORAGE_KEY = "schaltpult.capabilityCache";
export const CAPABILITY_CACHE_VERSION = 2;

/** The three session booleans the tree's tier-2 source selection keys off. */
export type SessionCapabilityRecord = {
  sessionList: boolean;
  loadSession: boolean;
  sessionResume: boolean;
  /** Absent = not advertised, or stored before it was recorded. */
  sessionDelete?: boolean;
};

type StoredProtocolRecord = NegotiatedProtocolRecord & { fingerprint: string };

export type CapabilityCache = ProtocolVersionCache & {
  /** Persist the record for one agent (immediate write for freshness). */
  update(agentName: string, record: SessionCapabilityRecord | PeerCapabilities): void;
  get(agentName: string): SessionCapabilityRecord | undefined;
  snapshot(): Record<string, SessionCapabilityRecord>;
  /** Await every durable write so far; rejects with captured failures. */
  flush(): Promise<void>;
};

function project(record: SessionCapabilityRecord | PeerCapabilities): SessionCapabilityRecord {
  return {
    sessionList: record.sessionList === true,
    loadSession: record.loadSession === true,
    sessionResume: record.sessionResume === true,
    ...(record.sessionDelete === true ? { sessionDelete: true } : {}),
  };
}

function isRecord(v: unknown): v is SessionCapabilityRecord {
  if (!isObjectLike(v)) return false;
  const r = v;
  return (
    typeof r.sessionList === "boolean" &&
    typeof r.loadSession === "boolean" &&
    typeof r.sessionResume === "boolean"
  );
}

function isProtocolRecord(v: unknown): v is StoredProtocolRecord {
  if (!isObjectLike(v)) return false;
  const r = v;
  return (
    (r.version === 1 || r.version === 2) &&
    typeof r.fingerprint === "string" &&
    typeof r.fellBackFromV2 === "boolean"
  );
}

export function createCapabilityCache(
  state: WorkspaceStateLike,
  deps: { log?: Log } = {},
): CapabilityCache & Latchable {
  const cache = createAgentsEntryCache<SessionCapabilityRecord, Record<string, StoredProtocolRecord>>(state, {
    key: CAPABILITY_CACHE_STORAGE_KEY,
    version: CAPABILITY_CACHE_VERSION,
    // Version 1 is the pre-V8 shape: `agents` only ("no version known").
    readVersions: [1, CAPABILITY_CACHE_VERSION],
    validateItem: isRecord,
    // Capability records are flat; get/snapshot return a shallow copy.
    clone: record => ({ ...record }),
    extra: {
      initial: {},
      read: document => readValidatedDictionary(document.protocols, isProtocolRecord),
      document: (agents, protocols) => ({
        version: CAPABILITY_CACHE_VERSION,
        agents,
        ...(Object.keys(protocols).length > 0 ? { protocols } : {}),
      }),
    },
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  return {
    update(agentName, record) {
      cache.update(agentName, project(record));
    },
    get(agentName) {
      return cache.get(agentName);
    },
    snapshot() {
      return cache.snapshot();
    },
    negotiatedVersion(agentName, fingerprint) {
      const record = getOwnValue(cache.extra(), agentName);
      if (record === undefined || record.fingerprint !== fingerprint) return undefined;
      return { version: record.version, fellBackFromV2: record.fellBackFromV2 };
    },
    recordNegotiatedVersion(agentName, fingerprint, record) {
      if (record.version !== 1 && record.version !== 2) return;
      const next = cloneDictionary(cache.extra());
      setOwnValue(next, agentName, {
        fingerprint,
        version: record.version as ProtocolVersion,
        fellBackFromV2: record.fellBackFromV2 === true,
      });
      cache.setExtra(next);
    },
    flush() {
      return cache.flush();
    },
    latch() {
      cache.latch();
    },
  };
}
