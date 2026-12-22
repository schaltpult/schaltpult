// Host-side retention of the last agentInfo reported per
// agentName, overwritten on every successful initialize (initial connect and
// Reconnect re-initialize). In-memory only — no persistence, and no
// teardown hook, so entries survive chat teardown.

export type AgentInfoRecord = { name: string; version: string };

export type AgentInfoStore = {
  get(agentName: string): AgentInfoRecord | undefined;
  /** `undefined` (a v1 agent that reports nothing) forgets the earlier record. */
  update(agentName: string, info: AgentInfoRecord | undefined): void;
  snapshot(): Record<string, AgentInfoRecord>;
};

export function createAgentInfoStore(): AgentInfoStore {
  const entries = new Map<string, AgentInfoRecord>();
  return {
    get(agentName) {
      return entries.get(agentName);
    },
    update(agentName, info) {
      if (info === undefined) { entries.delete(agentName); return; }
      entries.set(agentName, { name: info.name, version: info.version });
    },
    snapshot() {
      const out: Record<string, AgentInfoRecord> = {};
      for (const [agentName, info] of entries) out[agentName] = { ...info };
      return out;
    },
  };
}
