// Versioned per-agent entry dictionaries over workspaceState. The store owns
// the envelope read, own-key-safe dictionary updates, durable writes, flush and
// latch. Cloning and write suppression are explicit options because the two
// caches have different contracts.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import { isObjectLike } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";
import { cloneDictionary, getOwnValue, readValidatedDictionary, setOwnValue } from "./dictionary.js";
import { createWorkspaceWriter, readVersionedDocument } from "./workspaceDocuments.js";

export type AgentsEntryCacheOptions<T, E = undefined> = {
  key: string;
  /** Envelope version written. */
  version: number;
  validateItem(value: unknown): value is T;
  /** Clone one entry on get/snapshot; each cache states its own policy. */
  clone: (value: T) => T;
  /** Envelope versions accepted on read (default: [version]). */
  readVersions?: readonly number[];
  /** Skip a write when the entry serializes identically to the stored one. */
  suppressEqualWrites?: boolean;
  /** A sibling dictionary stored beside `agents` in the same envelope. */
  extra?: {
    initial: E;
    read(document: Record<string, unknown>): E;
    document(agents: Record<string, T>, extra: E): unknown;
  };
  log?: Log;
};

export type AgentsEntryCache<T, E = undefined> = {
  get(agentName: string): T | undefined;
  update(agentName: string, value: T): void;
  snapshot(): Record<string, T>;
  /** The sibling dictionary; undefined when none is configured. */
  extra(): E;
  /** Replace the sibling dictionary and persist the whole envelope. */
  setExtra(next: E): void;
  flush(): Promise<void>;
  latch(): void;
};

export function createAgentsEntryCache<T, E = undefined>(
  state: WorkspaceStateLike,
  options: AgentsEntryCacheOptions<T, E>,
): AgentsEntryCache<T, E> {
  const writer = createWorkspaceWriter(state, options.log ?? noopLog);
  const document = readVersionedDocument(state, options.key, options.readVersions ?? [options.version]);
  let agents: Record<string, T> = {};
  let extra: E = options.extra === undefined ? (undefined as E) : options.extra.initial;
  if (document !== undefined && isObjectLike(document.agents)) {
    agents = readValidatedDictionary(document.agents, options.validateItem);
    if (options.extra !== undefined) extra = options.extra.read(document);
  }

  function write(): void {
    const envelope = options.extra === undefined
      ? { version: options.version, agents }
      : options.extra.document(agents, extra);
    writer.write(options.key, envelope);
  }

  return {
    get(agentName) {
      const value = getOwnValue(agents, agentName);
      return value === undefined ? undefined : options.clone(value);
    },
    update(agentName, value) {
      const current = getOwnValue(agents, agentName);
      if (options.suppressEqualWrites === true && current !== undefined
        && JSON.stringify(current) === JSON.stringify(value)) return;
      const next = cloneDictionary(agents);
      setOwnValue(next, agentName, value);
      agents = next;
      write();
    },
    snapshot() {
      const out: Record<string, T> = {};
      for (const [name, value] of Object.entries(agents)) setOwnValue(out, name, options.clone(value));
      return out;
    },
    extra: () => extra,
    setExtra(next) {
      extra = next;
      write();
    },
    flush: () => writer.flush(),
    latch: () => writer.latch(),
  };
}
