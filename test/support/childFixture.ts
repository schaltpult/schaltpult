// Tracked real-child fixture lifetime: register every spawned child as soon as
// it exists and reap the whole list in a `finally`, so a setup step that throws
// after the spawn still kills the child (AGENTS.md: no summary-then-hang).

import type { SpawnedAgent } from "../../src/connection/spawnTypes.js";

/** Force-kill `agent` and wait a bounded time for its exit. */
export async function reapChild(agent: SpawnedAgent, timeoutMs = 3000): Promise<void> {
  try { agent.forceKill(); } catch { /* already gone */ }
  await Promise.race([
    agent.exited.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

export type ChildTracker = {
  /** Track `agent` and return it, so spawn sites stay one expression. */
  track<T extends SpawnedAgent>(agent: T): T;
  /** Reap every tracked child and clear the list (idempotent). */
  reapAll(): Promise<void>;
  /** Number of children still tracked. */
  size(): number;
};

/** A test-scoped list of real children reaped together in a `finally`. */
export function trackChildren(): ChildTracker {
  const children: SpawnedAgent[] = [];
  return {
    track(agent) {
      children.push(agent);
      return agent;
    },
    async reapAll() {
      const all = children.splice(0);
      await Promise.all(all.map((agent) => reapChild(agent)));
    },
    size: () => children.length,
  };
}
