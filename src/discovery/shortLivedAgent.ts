// Shared short-lived discovery agent lifecycle: owned retirement of one
// process+connection and the spawn -> stderr/exit observation -> connect
// attempt shell used by the listing and session deletion.

import type { ChildProcess } from "node:child_process";
import type { CrashInfo, ExitInfo, SpawnedAgent } from "../connection/spawnTypes.js";
import type { InitializeResult } from "../connection/initializeTypes.js";
import type { NegotiatedProtocol } from "../domain/agentProtocol.js";
import { retireOwned, type RetirementReason } from "../host/ownedRetirement.js";
import type { Log } from "../util/log.js";

export type ShortLivedConnection = { close(error?: Error): void };

export type CreateShortLivedAgentOptions = {
  process?: SpawnedAgent;
  connection?: ShortLivedConnection;
  reason: RetirementReason;
  /** Synchronous authority revocation before transport close and kill. */
  onRevoke?(): void;
  /** Called right after the transport was closed (caller clears its reference). */
  onConnectionClosed?(): void;
  track(completion: Promise<void>): void;
  log: Log;
};

export type ShortLivedAgent = {
  /** Retire the captured connection and process under the owned-retirement policy. */
  retire(): Promise<void>;
};

/** The boilerplate `retireOwned` ports for a short-lived discovery agent. */
export function createShortLivedAgent(options: CreateShortLivedAgentOptions): ShortLivedAgent {
  const { process, connection } = options;
  return {
    retire(): Promise<void> {
      return retireOwned(options.reason, {
        publish: () => {},
        revoke: () => options.onRevoke?.(),
        abort: () => {},
        optionalClose: async () => {},
        closeTransport() {
          try {
            connection?.close();
          } catch {
            /* already closed */
          }
          options.onConnectionClosed?.();
        },
        kill: () => (process !== undefined ? process.kill() : Promise.resolve()),
        ...(process !== undefined ? { exited: process.exited } : {}),
        track: options.track,
        log: options.log,
      });
    },
  };
}

export type ShortLivedExitPolicy = "fail" | "terminal";

export type ShortLivedExitHooks = {
  /**
   * "fail": a rejected `exited` reports through `exitError` only (listing).
   * "terminal": a rejected `exited` first reports the process stopped, then
   * `exitError` (session deletion).
   */
  onExitRejected: ShortLivedExitPolicy;
  /** Spawns without `onExitComplete` also report through onCrash/onCleanExit. */
  crashCallbacks: boolean;
  /** A complete terminal event (onExitComplete, or crash/clean for doubles). */
  terminal(info: CrashInfo): void;
  /** `process.exited` resolved while the spawn lacks `onExitComplete`. */
  exitWithoutComplete(info: ExitInfo | undefined): void;
  /** `process.exited` rejected (launch failure). */
  exitError(error: unknown): void;
};

/** Observe every exit path exactly once; returns whether the spawn can report completion. */
export function observeShortLivedExit(
  process: SpawnedAgent,
  hooks: ShortLivedExitHooks,
): { hasExitComplete: boolean } {
  const hasExitComplete = typeof process.onExitComplete === "function";
  process.exited
    .then(
      (info) => {
        if (!hasExitComplete) hooks.exitWithoutComplete(info);
      },
      (error: unknown) => {
        if (!hasExitComplete && hooks.onExitRejected === "terminal") {
          hooks.exitWithoutComplete(undefined);
          hooks.exitError(error);
          return;
        }
        throw error;
      },
    )
    .catch((error: unknown) => hooks.exitError(error));
  if (hasExitComplete) {
    process.onExitComplete!(hooks.terminal);
  } else if (hooks.crashCallbacks) {
    process.onCrash(hooks.terminal);
    process.onCleanExit?.(hooks.terminal);
  }
  return { hasExitComplete };
}

export type ShortLivedAttemptOptions<C extends ShortLivedConnection> = {
  agentName: string;
  /** Throws to refuse this attempt before any spawn (closed/stopped/late). */
  guard?(): void;
  spawn(): SpawnedAgent;
  redact(text: string): string;
  /** Debug sink for one redacted stderr line. */
  stderr(line: string): void;
  /** The caller records the spawned process before any handler runs. */
  onProcess(process: SpawnedAgent): void;
  connect(child: ChildProcess, agentName: string, negotiated: NegotiatedProtocol): C;
  onConnection(connection: C): void;
  exit: ShortLivedExitHooks;
  initialize(connection: C, negotiated: NegotiatedProtocol): Promise<InitializeResult>;
  discard(attempt: { process: SpawnedAgent; connection: C }): Promise<void> | void;
  negotiated: NegotiatedProtocol;
};

export type ShortLivedAttempt<C extends ShortLivedConnection> = {
  process: SpawnedAgent;
  connection: C;
  hasExitComplete: boolean;
  initialize(): Promise<InitializeResult>;
  discard(): Promise<void>;
};

/** One spawn -> stderr/exit wiring -> connect attempt for negotiateProtocol. */
export function createShortLivedAttempt<C extends ShortLivedConnection>(
  options: ShortLivedAttemptOptions<C>,
): ShortLivedAttempt<C> {
  options.guard?.();
  const process = options.spawn();
  options.onProcess(process);
  process.onStderrLine(line => options.stderr(options.redact(line)));
  const { hasExitComplete } = observeShortLivedExit(process, options.exit);
  const connection = options.connect(process.child, options.agentName, options.negotiated);
  options.onConnection(connection);
  return {
    process,
    connection,
    hasExitComplete,
    initialize: () => options.initialize(connection, options.negotiated),
    discard: async () => {
      await options.discard({ process, connection });
    },
  };
}

