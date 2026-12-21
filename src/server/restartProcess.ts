// Reset-all process restart (spec 10.6.1/10.6.2). The first reset turns the
// original process into a thin wrapper that forks the server again; later
// resets exit the child with RESET_RESTART_EXIT_CODE and the wrapper respawns
// it. The bound host/port and the in-memory auth state travel over the fork's
// IPC channel, never argv. At most one wrapper level ever exists.

import { fork, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import type { AuthHandoff } from "./auth.js";
import { RESET_RESTART_EXIT_CODE, RESET_STOPPED_EXIT_CODE } from "./resetAll.js";

import type { Log } from "../util/log.js";
export const CHILD_ENV_FLAG = "SCHALTPULT_RESTART_CHILD";
export const HANDOFF_MESSAGE = "schaltpult/handoff";
export const LISTENING_MESSAGE = "schaltpult/listening";
export const RESTART_MESSAGE = "schaltpult/restart";
export const FAILED_MESSAGE = "schaltpult/failed";

/** The bound address and auth state the next process must reuse. */
export type Handoff = { host?: string; port: number; auth: AuthHandoff };

/** How long the wrapper waits for a child to report that it is listening. */
export const CHILD_LISTEN_TIMEOUT_MS = 30_000;
export const BIND_RETRY_MS = 5000;

type Msg = { type: string; [key: string]: unknown };

function isMsg(value: unknown): value is Msg {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}

/** The child side: wait for the wrapper's handoff (first IPC message). */
export function receiveHandoff(proc: Pick<NodeJS.Process, "on" | "off">, timeoutMs = 10_000): Promise<Handoff> {
  return new Promise<Handoff>((resolve, reject) => {
    const timer = setTimeout(() => { proc.off("message", onMessage); reject(new Error("no handoff from the wrapper")); }, timeoutMs);
    function onMessage(message: unknown): void {
      if (!isMsg(message) || message.type !== HANDOFF_MESSAGE) return;
      clearTimeout(timer);
      proc.off("message", onMessage);
      resolve(message.handoff as Handoff);
    }
    proc.on("message", onMessage);
  });
}

export type WrapperPorts = {
  /** Fork the server entry again (injectable for tests). */
  forkChild(): ChildProcess;
  log: Log;
  /** Exit this wrapper process. */
  exit(code: number): void;
};

export type Wrapper = {
  /** Start the first child; resolves once it listens, rejects when it cannot. */
  start(handoff: Handoff): Promise<void>;
  /** Forward a signal to the live child. */
  forward(signal: NodeJS.Signals): void;
  active(): boolean;
};

export function createWrapper(ports: WrapperPorts): Wrapper {
  let child: ChildProcess | undefined;
  let handoff: Handoff | undefined;
  let signalled = false;

  function spawn(): Promise<void> {
    const current = ports.forkChild();
    child = current;
    return new Promise<void>((resolve, reject) => {
      let listening = false;
      let settled = false;
      let nextAuth: AuthHandoff | undefined;
      let failure: string | undefined;
      const timer = setTimeout(() => {
        failure = "the restarted server did not start listening in time";
        current.kill("SIGKILL");
      }, CHILD_LISTEN_TIMEOUT_MS);
      current.on("message", (message: unknown) => {
        if (!isMsg(message)) return;
        if (message.type === LISTENING_MESSAGE && !listening) {
          listening = true;
          clearTimeout(timer);
          resolve();
        } else if (message.type === RESTART_MESSAGE && message.auth !== undefined && handoff !== undefined) {
          nextAuth = message.auth as AuthHandoff;
        } else if (message.type === FAILED_MESSAGE) {
          failure = String(message.reason ?? "unknown");
        }
      });
      current.on("error", (error) => {
        failure ??= error.message;
        // A child that could not be spawned never emits 'exit': settle here.
        if (listening || settled) return;
        settled = true;
        clearTimeout(timer);
        if (child === current) child = undefined;
        current.kill("SIGKILL");
        reject(new Error(failure));
      });
      current.on("exit", (code, signal) => {
        clearTimeout(timer);
        if (child === current) child = undefined;
        // The user asked to stop while a restart was under way (the child died
        // of the forwarded signal, or was already leaving to be respawned):
        // that is the requested stop, not a failed restart.
        const stoppedBySignal = signal === "SIGINT" || signal === "SIGTERM" || signal === "SIGHUP";
        if (signalled && !settled && (code === RESET_RESTART_EXIT_CODE || (!listening && stoppedBySignal))) {
          settled = true;
          ports.exit(0);
          return;
        }
        if (!listening) {
          if (settled) return;
          settled = true;
          reject(new Error(failure ?? `the restarted server exited before listening (${signal ?? code})`));
          return;
        }
        if (code === RESET_RESTART_EXIT_CODE) {
          if (nextAuth !== undefined && handoff !== undefined) handoff = { ...handoff, auth: nextAuth };
          void restartAgain();
          return;
        }
        ports.exit(code ?? (signal === null ? 1 : 1));
      });
      if (handoff !== undefined) current.send({ type: HANDOFF_MESSAGE, handoff });
    });
  }

  async function restartAgain(): Promise<void> {
    try {
      await spawn();
    } catch (error) {
      stopped(error);
    }
  }

  function stopped(error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    ports.log.error(`reset complete, restart failed: ${reason}; start the server again`);
    ports.exit(RESET_STOPPED_EXIT_CODE);
  }

  return {
    async start(first) {
      handoff = first;
      await spawn();
    },
    forward(signal) {
      signalled = true;
      child?.kill(signal);
    },
    active: () => handoff !== undefined,
  };
}

/** The production fork: same entry, execArgv, argv, env and cwd; stdio inherited,
 * not detached, so the child stays in the terminal's process group. */
export function forkServerChild(): ChildProcess {
  return fork(process.argv[1], process.argv.slice(2), {
    execArgv: process.execArgv,
    env: { ...process.env, [CHILD_ENV_FLAG]: "1" },
    cwd: process.cwd(),
    stdio: ["inherit", "inherit", "inherit", "ipc"],
    detached: false,
  });
}

export type RestartHookDeps = {
  /** The running server, or undefined before it started. */
  server(): { address(): AddressInfo | string | null; authHandoff(): AuthHandoff; dispose(): Promise<void> } | undefined;
  /** True once a stop signal arrived: shutdown owns the exit, nothing may fork. */
  stopping(): boolean;
  host: string | undefined;
  isRestartChild: boolean;
  /** Restart child only: hand the auth state up to the wrapper. */
  sendRestartToWrapper(auth: AuthHandoff): Promise<void>;
  exit(code: number): void;
  /** First reset: become the wrapper and fork the server again. */
  startWrapper(next: Handoff): Promise<void>;
};

/** The reset-all restart step. Rejecting means the restart failed. A stop
 * request that lands anywhere in the window turns it into a no-op: no fork, no
 * restart exit code. The auth state is read after the listener closed, so a
 * logout that landed while it was closing is carried to the next process. */
export function createRestartHook(deps: RestartHookDeps): () => Promise<void> {
  return async () => {
    const current = deps.server();
    if (current === undefined) throw new Error("server not running");
    if (deps.stopping()) return;
    const address = current.address();
    if (address === null || typeof address === "string") throw new Error("listener unavailable");
    await current.dispose().catch(() => undefined);
    const next: Handoff = {
      ...(deps.host === undefined ? {} : { host: deps.host }),
      port: address.port,
      auth: current.authHandoff(),
    };
    if (deps.stopping()) return;
    if (deps.isRestartChild) {
      // Later resets never nest a wrapper: hand the auth state up and let the wrapper respawn.
      await deps.sendRestartToWrapper(next.auth);
      deps.exit(RESET_RESTART_EXIT_CODE);
      return;
    }
    await deps.startWrapper(next);
  };
}
