// Reset-all: the host-neutral core shared by the VS Code extension and the
// standalone web app. It owns the confirmation phrase and its exact-match
// check, the confirmation copy builder, the step sequencer over per-surface
// ports, the failure/skip collection and the outcome text. Hosts supply only
// adapters (configuration/mementos/files, prompts, reload/restart).
// Pure module: no vscode, no node imports.

import type { Log, LogLine } from "../util/log.js";

export {
  RESET_PHRASE,
  buildResetCopy,
  isResetPhrase,
  type ResetCopy,
} from "../wire/resetPhrase.js";

// ---------------------------------------------------------------- sequencer

export type ResetFailure = { surface: string; item: string; reason: string };
export type ResetSkip = { surface: string; item: string; reason: string };

/** Collects failures and skips; a skip is never a failure. */
export type ResetCollector = {
  fail(surface: string, item: string, error: unknown): void;
  skip(surface: string, item: string, reason: string): void;
  note(line: string): void;
};

export type ResetOutcome = {
  ok: boolean;
  failures: readonly ResetFailure[];
  skips: readonly ResetSkip[];
  notes: readonly string[];
};

export type ResetSurface = {
  name: string;
  /** Clear this surface. Throwing is recorded as a failure of the surface. */
  clear(collector: ResetCollector): Promise<void> | void;
};

export type ResetPorts = {
  /** Step 1: one-way persistence latch on every live store. */
  latch(): Promise<void> | void;
  /** Step 2: await in-flight durable writes (failures ignored by the host). */
  drain(): Promise<void> | void;
  /** Step 3: stop reactions (config handlers, mutating intents, chats). */
  quiesce(): Promise<void> | void;
  /** Step 4-6: independent surfaces, attempted in order. */
  surfaces: readonly ResetSurface[];
  /** Step 7: report (log / modal / broadcast). May resolve after user input. */
  report(outcome: ResetOutcome): Promise<void> | void;
  /** Step 8: reload / restart. Always called once after latch began. */
  restart(outcome: ResetOutcome): Promise<void> | void;
  log?: Log;
};

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs confirm-passed steps 1..8. The caller has already validated the phrase.
 * From the first step on the reset is committed: no step failure prevents the
 * report and the restart.
 */
export async function runReset(ports: ResetPorts): Promise<ResetOutcome> {
  const failures: ResetFailure[] = [];
  const skips: ResetSkip[] = [];
  const notes: string[] = [];
  const collector: ResetCollector = {
    fail: (surface, item, error) => {
      failures.push({ surface, item, reason: reasonOf(error) });
    },
    skip: (surface, item, reason) => {
      skips.push({ surface, item, reason });
    },
    note: (line) => {
      notes.push(line);
    },
  };
  const guarded = async (surface: string, item: string, step: () => Promise<void> | void): Promise<void> => {
    try {
      await step();
    } catch (error) {
      collector.fail(surface, item, error);
    }
  };
  await guarded("reset", "persistence latch", ports.latch);
  await guarded("reset", "drain writes", ports.drain);
  await guarded("reset", "quiesce", ports.quiesce);
  for (const surface of ports.surfaces) {
    await guarded(surface.name, "clear", () => surface.clear(collector));
  }
  const outcome: ResetOutcome = { ok: failures.length === 0, failures, skips, notes };
  const log = ports.log;
  if (log !== undefined) {
    for (const line of formatOutcomeLog(outcome)) log[line.level](line.line);
  }
  await guarded("reset", "report", () => ports.report(outcome));
  await guarded("reset", "restart", () => ports.restart(outcome));
  return { ...outcome, ok: outcome.ok && failures.length === 0 };
}

// --------------------------------------------------------------- outcome text

/** Log lines: one outcome line, then every skip/failure/note. */
export function formatOutcomeLog(outcome: ResetOutcome): LogLine[] {
  const head = outcome.ok
    ? "reset: completed"
    : `reset: completed with ${outcome.failures.length} failure(s)`;
  return [
    { level: outcome.ok ? "info" : "error", line: head },
    ...outcome.failures.map((f): LogLine => ({ level: "error", line: `reset: failed ${f.surface} ${f.item}: ${f.reason}` })),
    ...outcome.skips.map((s): LogLine => ({ level: "warn", line: `reset: skipped ${s.surface} ${s.item}: ${s.reason}` })),
    ...outcome.notes.map((n): LogLine => ({ level: "info", line: `reset: ${n}` })),
  ];
}

/** Modal/blocking error text; undefined for a full success. `reloads` is the
 * host phrase for what happens next ("The window will reload"). */
export function formatFailureMessage(outcome: ResetOutcome, next: string): string | undefined {
  if (outcome.failures.length === 0) return undefined;
  const items = outcome.failures.map((f) => `${f.surface}: ${f.item} (${f.reason})`).join("; ");
  return `Schaltpult could not reset everything. Failed: ${items}. ${next}`;
}

/** Exclusive in-progress latch (single-flight). Released only by `release()`. */
export function createResetGate(): { tryEnter(): boolean; release(): void; busy(): boolean } {
  let busy = false;
  return {
    tryEnter: () => {
      if (busy) return false;
      busy = true;
      return true;
    },
    release: () => {
      busy = false;
    },
    busy: () => busy,
  };
}
