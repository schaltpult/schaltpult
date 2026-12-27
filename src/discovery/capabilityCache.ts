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
import { cloneDictionary, getOwnValue, readValidatedDictionary, setOwnValue } from "../storage/dictionary.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { isObjectLike } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";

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

type StoredCache = {
  agents: Record<string, SessionCapabilityRecord>;
  protocols: Record<string, StoredProtocolRecord>;
};

/**
 * Defensive read: unknown version or garbage shape → {}.
 * Version 1 is the pre-V8 shape: `agents` only, so every entry reads as "no
 * version known". Version 2 adds a per-agent `protocols` dictionary keyed by
 * name; a malformed entry is dropped alone, never the whole document.
 */
function readCache(state: WorkspaceStateLike): StoredCache {
  const raw = state.get(CAPABILITY_CACHE_STORAGE_KEY);
  if (!isObjectLike(raw)) return { agents: {}, protocols: {} };
  const shape = raw;
  if ((shape.version !== 1 && shape.version !== CAPABILITY_CACHE_VERSION) ||
      typeof shape.agents !== "object" || shape.agents === null) {
    return { agents: {}, protocols: {} };
  }
  return {
    agents: readValidatedDictionary(shape.agents, isRecord),
    protocols: readValidatedDictionary(shape.protocols, isProtocolRecord),
  };
}

export function createCapabilityCache(
  state: WorkspaceStateLike,
  deps: { log?: Log } = {},
): CapabilityCache & Latchable {
  let { agents, protocols } = readCache(state);
  const writer: VersionedWriter = createVersionedWriter({
    update: (key, value) => state.update(key, value),
    log: deps.log ?? noopLog,
  });

  function persist(): void {
    writer.write(CAPABILITY_CACHE_STORAGE_KEY, {
      version: CAPABILITY_CACHE_VERSION,
      agents,
      ...(Object.keys(protocols).length > 0 ? { protocols } : {}),
    });
  }

  return {
    update(agentName, record) {
      const next = cloneDictionary(agents);
      setOwnValue(next, agentName, project(record));
      agents = next;
      persist();
    },
    get(agentName) {
      const record = getOwnValue(agents, agentName);
      return record === undefined ? undefined : { ...record };
    },
    snapshot() {
      const out: Record<string, SessionCapabilityRecord> = {};
      for (const [name, record] of Object.entries(agents)) setOwnValue(out, name, { ...record });
      return out;
    },
    negotiatedVersion(agentName, fingerprint) {
      const record = getOwnValue(protocols, agentName);
      if (record === undefined || record.fingerprint !== fingerprint) return undefined;
      return { version: record.version, fellBackFromV2: record.fellBackFromV2 };
    },
    recordNegotiatedVersion(agentName, fingerprint, record) {
      if (record.version !== 1 && record.version !== 2) return;
      const next = cloneDictionary(protocols);
      setOwnValue(next, agentName, {
        fingerprint,
        version: record.version as ProtocolVersion,
        fellBackFromV2: record.fellBackFromV2 === true,
      });
      protocols = next;
      persist();
    },
    flush() {
      return writer.flush();
    },
    latch() {
      writer.latch();
    },
  };
}
