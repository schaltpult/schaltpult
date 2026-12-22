// Global mocha leak guard (WS1). Loaded through `require` in config/.mocharc*.json so
// every unit/soak run intercepts the spawn seam, tracks each real child in a
// process-ownership ledger, and turns an escaped child into a diagnosable test
// failure instead of a summary-then-hang.
import {
  createProcessOwnership,
  createShutdownDeadline,
  type ProcessOwner,
} from "../../src/host/processOwnership.js";
import type { SpawnOptions } from "../../src/connection/spawn.js";
import type { AgentDefinition, SpawnedAgent } from "../../src/connection/spawnTypes.js";
import type { Log } from "../../src/util/log.js";

type SpawnModule = { spawnAgent: typeof import("../../src/connection/spawn.js").spawnAgent };

// TS2540: an ES import namespace cannot be assigned. The emitted CommonJS
// export is writable and every compiled caller reads the property per call.
const spawnModule = require("../../src/connection/spawn.js") as SpawnModule;
const realSpawnAgent = spawnModule.spawnAgent;

const log: Log = {
  error: (line) => { console.error(line); },
  warn: (line) => { console.error(line); },
  info: (line) => { console.error(line); },
  debug: (line) => { console.error(line); },
};
const ownership = createProcessOwnership({ log });

type GuardedRecord = ProcessOwner & {
  child: SpawnedAgent["child"];
  exited: SpawnedAgent["exited"];
  pid: number | undefined;
  spawnfile: string;
  argv: string[];
  /** Set when the caller (or a suite hook) issued kill()/forceKill(). */
  killRequested: boolean;
};

const records = new Map<ProcessOwner, GuardedRecord>();

function releaseRecord(record: GuardedRecord): void {
  records.delete(record);
  ownership.release(record);
}

function isAlive(record: GuardedRecord): boolean {
  return record.child.exitCode === null && record.child.signalCode === null;
}

/** Race with a cancellable timer: the referenced timeout is cleared on both paths. */
async function raceTimeout(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function drain(title: string, testFailed: boolean): Promise<void> {
  if (ownership.size() === 0) return;

  // Root exit alone never fires onRetired (src/connection/spawn.ts:220-233), so provably
  // dead roots are released here without a diagnosis.
  for (const record of [...records.values()]) {
    if (!isAlive(record)) releaseRecord(record);
  }
  if (ownership.size() === 0) return;

  // In-flight-retirement grace: a kill the test or its suite hook already
  // issued dispatches its exit event inside this window. A child nobody killed
  // stays alive and is classified below.
  const pending = [...records.values()].filter(isAlive);
  const exitOutcomes = new Map<GuardedRecord, "exited" | "rejected">();
  if (pending.length > 0) {
    await raceTimeout(
      Promise.all(pending.map(async (record) => {
        try {
          await record.exited;
          exitOutcomes.set(record, "exited");
        } catch {
          exitOutcomes.set(record, "rejected");
        }
      })),
      250,
    );
  }
  // A rejected `exited` means the root never launched: treat it as dead.
  for (const [record, outcome] of exitOutcomes) {
    if (outcome === "rejected" || !isAlive(record)) releaseRecord(record);
  }

  const leaks: GuardedRecord[] = [];
  for (const record of [...records.values()]) {
    if (!isAlive(record)) {
      releaseRecord(record);
      continue;
    }
    // Alive with no retirement request: the test never asked to retire it.
    if (!record.killRequested) leaks.push(record);
  }

  ownership.killAll();
  const deadline = createShutdownDeadline({
    budgetMs: 3000,
    force: () => ownership.forceAll(),
    log,
  });
  try {
    await Promise.race([ownership.settled(), deadline.completion]);
  } finally {
    // Referenced on purpose upstream; without cancel() the budget keeps mocha alive.
    deadline.cancel();
  }

  if (ownership.size() > 0) {
    ownership.forceAll();
    await raceTimeout(ownership.settled(), 1000);
  }

  // Backstop: release roots that died during the settle, and record any root
  // that resisted the budget — even one that requested retirement.
  for (const record of [...records.values()]) {
    if (!isAlive(record)) {
      releaseRecord(record);
      continue;
    }
    if (!leaks.includes(record)) leaks.push(record);
  }

  const lines = leaks.map((record) =>
    `${title} leaked agent pid=${record.pid} ${record.spawnfile} ${record.argv.join(" ")}`);
  for (const line of lines) console.error(line);
  if (!testFailed && lines.length > 0) throw new Error(lines.join("\n"));
}

spawnModule.spawnAgent = (agentDefinition: AgentDefinition, cwd: string, options: SpawnOptions = {}): SpawnedAgent => {
  let record: GuardedRecord | undefined;
  const forwarded: SpawnOptions = {
    onRetired: () => {
      if (record !== undefined) releaseRecord(record);
      options.onRetired?.();
    },
  };
  if (options.baseEnv !== undefined) forwarded.baseEnv = options.baseEnv;

  const spawned = realSpawnAgent(agentDefinition, cwd, forwarded);
  const originalKill = spawned.kill.bind(spawned);
  const originalForceKill = spawned.forceKill.bind(spawned);
  const acquired: GuardedRecord = {
    child: spawned.child,
    exited: spawned.exited,
    pid: spawned.child.pid,
    spawnfile: spawned.child.spawnfile,
    argv: [...spawned.child.spawnargs],
    killRequested: false,
    kill: () => {
      acquired.killRequested = true;
      return originalKill();
    },
    forceKill: () => {
      acquired.killRequested = true;
      originalForceKill();
    },
  };
  record = acquired;
  records.set(acquired, acquired);
  ownership.acquire(acquired);
  // Caller-issued kills must be observable as `killRequested`.
  spawned.kill = acquired.kill;
  spawned.forceKill = acquired.forceKill;
  return spawned;
};

export const leakGuard = {
  patched: true,
  isActive: (): boolean => spawnModule.spawnAgent !== realSpawnAgent,
  size: (): number => ownership.size(),
  snapshot: (): { pid: number | undefined; argv: string[] }[] =>
    [...records.values()].map((record) => ({ pid: record.pid, argv: record.argv })),
  drain,
};

let registered = false;
if (!registered) {
  registered = true;
  // Synchronous backstop for Ctrl-C and natural exit.
  process.on("exit", () => { ownership.forceAll(); });
}

export const mochaHooks = {
  async afterEach(this: Mocha.Context): Promise<void> {
    const title = this.currentTest?.fullTitle() ?? "unknown test";
    const failed = this.currentTest?.state === "failed";
    await leakGuard.drain(title, failed);
  },
  after(): void {
    if (ownership.size() === 0) return;
    const snapshot = leakGuard.snapshot();
    for (const entry of snapshot) {
      console.error(`  pid=${entry.pid} ${entry.argv.join(" ")}`);
    }
    throw new Error(`processGuard: ${snapshot.length} agent(s) still acquired at suite end`);
  },
};
