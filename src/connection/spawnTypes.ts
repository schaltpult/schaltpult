// Spawn-boundary types: the agent definition, the owned-process handle and exit facts.
// A leaf module, so processTree/* and spawn.ts do not import each other.

import type { ChildProcess } from "node:child_process";
import type { AgentProtocol } from "../domain/agentProtocol.js";

export type AgentDefinition = {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  displayName?: string;
  protocol?: AgentProtocol;
  /** Session option ids hidden from the chat's options UI for this agent; display only. */
  hiddenOptions?: string[];
};

export type ExitInfo = { code: number | null; signal: NodeJS.Signals | null };
export type CrashInfo = ExitInfo & { stderr: string };

/** Spawn-mechanism telemetry enum: the platform launch branch —
 * POSIX process-group spawn or the Windows Job-Object spawn. */
export type SpawnMechanism = "posix" | "windows";

export type SpawnedAgent = {
  child: ChildProcess;
  /** Mechanism this agent was launched with (telemetry only). */
  readonly mechanism: SpawnMechanism;
  /** Resolves when the child exits (any reason). */
  exited: Promise<ExitInfo>;
  /**
   * Retires the owned tree; POSIX sends TERM, then KILL after 5 s if needed.
   * Idempotent; completion belongs to tree retirement, not root exit.
   * Windows closes input before its helper retires the owned Job Object.
   */
  kill(): Promise<void>;
  /**
   * Immediate forced retirement (POSIX: SIGKILL to the captured group; Windows:
   * the helper's force path). Synchronous and idempotent; joins the same
   * completion as `kill()`, and is inert once retirement settles.
   */
  forceKill(): void;
  /** Mirror callback: every complete stderr line (for logging / timeline rows). */
  onStderrLine(callback: (line: string) => void): void;
  /** Fires when the process dies unexpectedly (non-zero exit or signal), with flushed stderr. */
  onCrash(callback: (info: CrashInfo) => void): void;
  /** Fires when the process ends by itself with code 0, after stderr drained.
   * Not a crash, but the connection is gone. Optional for hand-built doubles. */
  onCleanExit?(callback: (info: CrashInfo) => void): void;
  /** Fires once when the process and stderr completion finished, for every exit
   * reason (including intentional termination). Optional for hand-built doubles. */
  onExitComplete?(callback: (info: CrashInfo) => void): void;
};

export type OwnedProcess = Pick<SpawnedAgent, "child" | "exited" | "kill" | "forceKill">;
