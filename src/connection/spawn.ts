// Literal agent argv, shared stderr decoding, and platform-owned process trees.

import { execFile as execFileCb, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { launchPosix } from "../processTree/posix.js";
import { launchWindows } from "../processTree/windows.js";
import { RetirementUnconfirmedError } from "../processTree/retirement.js";
import type { AgentDefinition, ExitInfo, CrashInfo, SpawnMechanism, SpawnedAgent } from "./spawnTypes.js";
import type { Log } from "../util/log.js";

let cachedShellEnv: NodeJS.ProcessEnv | undefined;
let shellEnvPromise: Promise<NodeJS.ProcessEnv> | undefined;
let shellEnvFallbackLogged = false;
type ShellEnvLog = Pick<Log, "debug">;

/** Bounded tail of agent stderr retained for the crash payload. */
export const STDERR_TAIL_MAX_BYTES = 64 * 1024;
/** After process exit, wait at most this long for stderr to close before completing. */
export const STDERR_CLOSE_GRACE_MS = 250;
const STDERR_TRUNCATION_MARKER = "[stderr truncated]\n";

/** Unique marker printed before `env -0`; rc-file stdout noise before it is ignored. */
function shellEnvMarker(): string {
  return `__SCHALTPULT_ENV_${randomBytes(12).toString("hex")}__`;
}

function shellEnvProbeCommand(marker: string): string {
  return `printf '%s' '${marker}'; env -0`;
}

/** Parse `env -0` output after the unique marker; undefined when the marker is
 * absent. Multi-line values stay intact across NUL-delimited entries. */
export function parseShellEnvNulOutput(output: string, marker: string): Record<string, string> | undefined {
  const at = output.indexOf(marker);
  if (at < 0) return undefined;
  const env: Record<string, string> = {};
  for (const entry of output.slice(at + marker.length).split("\0")) {
    const eq = entry.indexOf("=");
    if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return env;
}

/** Legacy newline-split fallback for shells without `env -0`. */
export function parseShellEnvLines(output: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const eq = line.indexOf("=");
    if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return env;
}

function logShellEnvFallback(log: ShellEnvLog | undefined): void {
  if (shellEnvFallbackLogged || log === undefined) return;
  shellEnvFallbackLogged = true;
  log.debug("login-shell env -0 unsupported; falling back to newline-split env output");
}

function unsupportedEnvProbe(error: unknown): boolean {
  const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" && status !== 0;
}

function readShellEnvSync(shell: string, baseEnv: NodeJS.ProcessEnv, log: ShellEnvLog | undefined): Record<string, string> | undefined {
  const marker = shellEnvMarker();
  try {
    const out = execFileSync(shell, ["-l", "-c", shellEnvProbeCommand(marker)], {
      encoding: "utf8",
      timeout: 5000,
      env: baseEnv,
    });
    const parsed = parseShellEnvNulOutput(String(out), marker);
    if (parsed !== undefined) return parsed;
  } catch (error) {
    if (!unsupportedEnvProbe(error)) return undefined;
  }
  logShellEnvFallback(log);
  try {
    const out = execFileSync(shell, ["-l", "-c", "env"], {
      encoding: "utf8",
      timeout: 5000,
      env: baseEnv,
    });
    return parseShellEnvLines(String(out));
  } catch {
    return undefined;
  }
}

function readShellEnvAsync(shell: string, baseEnv: NodeJS.ProcessEnv, log: ShellEnvLog | undefined): Promise<Record<string, string> | undefined> {
  return new Promise((resolve) => {
    const marker = shellEnvMarker();
    const fallback = (): void => {
      logShellEnvFallback(log);
      execFileCb(shell, ["-l", "-c", "env"], {
        encoding: "utf8",
        timeout: 5000,
        env: baseEnv,
      }, (fallbackErr, fallbackOut) => {
        resolve(fallbackErr ? undefined : parseShellEnvLines(String(fallbackOut)));
      });
    };
    execFileCb(shell, ["-l", "-c", shellEnvProbeCommand(marker)], {
      encoding: "utf8",
      timeout: 5000,
      env: baseEnv,
    }, (err, stdout) => {
      if (err !== null) {
        if (unsupportedEnvProbe(err)) fallback();
        else resolve(undefined);
        return;
      }
      const parsed = parseShellEnvNulOutput(String(stdout), marker);
      if (parsed !== undefined) {
        resolve(parsed);
        return;
      }
      fallback();
    });
  });
}

/** Keep the last bytes of stderr within STDERR_TAIL_MAX_BYTES, preserving order. */
function appendBoundedTail(chunks: Buffer[], state: { bytes: number }, chunk: Buffer): void {
  if (chunk.length === 0) return;
  chunks.push(chunk);
  state.bytes += chunk.length;
  while (state.bytes > STDERR_TAIL_MAX_BYTES) {
    const overflow = state.bytes - STDERR_TAIL_MAX_BYTES;
    const head = chunks[0]!;
    if (head.length <= overflow) {
      chunks.shift();
      state.bytes -= head.length;
    } else {
      // Copy the retained slice so a huge incoming chunk cannot keep its whole buffer alive.
      chunks[0] = Buffer.from(head.subarray(overflow));
      state.bytes -= overflow;
    }
  }
}

/**
 * Login-shell environment (POSIX), captured once and cached. Falls back to
 * `process.env` on failure or on Windows where there is no login-shell probe.
 * Values captured here are never logged.
 */
export function captureShellEnv(log?: ShellEnvLog): NodeJS.ProcessEnv {
  if (cachedShellEnv) return cachedShellEnv;
  if (process.platform === "win32") {
    cachedShellEnv = process.env;
    return cachedShellEnv;
  }
  // An in-flight warm-up owns the probe; re-probing synchronously here would
  // block the extension host for up to 5 s — exactly what warmShellEnv avoids.
  // Callers that need the warm env must await warmShellEnv().
  if (shellEnvPromise) return process.env;
  const shell = process.env.SHELL ?? "/bin/sh";
  try {
    cachedShellEnv = readShellEnvSync(shell, { ...process.env, PS1: "" }, log) ?? process.env;
  } catch {
    cachedShellEnv = process.env;
  }
  return cachedShellEnv;
}

/**
 * Async warm-up of the login-shell env, memoized: fills the cache used by
 * `captureShellEnv` so the first interactive use never blocks the extension
 * host on a sync shell probe. Falls back to `process.env` like the sync path.
 */
export function warmShellEnv(log?: ShellEnvLog): Promise<NodeJS.ProcessEnv> {
  if (cachedShellEnv) return Promise.resolve(cachedShellEnv);
  if (shellEnvPromise) return shellEnvPromise;
  const settle = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
    cachedShellEnv ??= env;
    return cachedShellEnv;
  };
  if (process.platform === "win32") {
    shellEnvPromise = Promise.resolve(settle(process.env));
    return shellEnvPromise;
  }
  const shell = process.env.SHELL ?? "/bin/sh";
  shellEnvPromise = new Promise((resolve) => {
    void readShellEnvAsync(shell, { ...process.env, PS1: "" }, log).then((env) => {
      resolve(settle(env ?? process.env));
    });
  });
  return shellEnvPromise;
}

export type SpawnOptions = {
  /** Base environment; defaults to the cached login-shell env. */
  baseEnv?: NodeJS.ProcessEnv;
  /**
   * Owned-retirement observer: fires exactly once when the acquired process's
   * retirement is confirmed — never for root exit alone, and never for an
   * unconfirmed retirement rejection (the process may still be alive).
   */
  onRetired?: () => void;
};

export function spawnAgent(agentDefinition: AgentDefinition, cwd: string, options: SpawnOptions = {}): SpawnedAgent {
  const baseEnv = options.baseEnv ?? captureShellEnv();
  const mergedEnv: NodeJS.ProcessEnv = {};
  for (const source of [baseEnv, agentDefinition.env ?? {}]) {
    for (const [key, value] of Object.entries(source)) {
      mergedEnv[process.platform === "win32" ? key.toUpperCase() : key] = value;
    }
  }
  const owned = process.platform === "win32"
    ? launchWindows(agentDefinition, cwd, mergedEnv)
    : launchPosix(agentDefinition, cwd, mergedEnv);
  const mechanism: SpawnMechanism = process.platform === "win32" ? "windows" : "posix";
  const { child, exited } = owned;
  let killRequested = false;
  let retirementObserved = false;

  // Streaming decode: one persistent decoder per spawned stderr
  // stream — chunk-local decoding corrupts multibyte characters split across
  // data events. Raw bytes are kept in a bounded tail for crash diagnostics.
  const stderrTail: Buffer[] = [];
  const stderrTailState = { bytes: 0 };
  let stderrTruncated = false;
  const decoder = new StringDecoder("utf8");
  let pendingLine = "";
  const stderrLineCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  const cleanExitCbs: Array<(info: CrashInfo) => void> = [];
  const exitCompleteCbs: Array<(info: CrashInfo) => void> = [];

  function emitLines(text: string): void {
    pendingLine += text;
    const lines = pendingLine.split("\n");
    pendingLine = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length > 0) for (const cb of stderrLineCbs) cb(line);
    }
  }

  function flushPendingLine(): void {
    if (pendingLine.length > 0) {
      for (const cb of stderrLineCbs) cb(pendingLine);
      pendingLine = "";
    }
  }

  // Single idempotent completion owner: fires once the child has exited and
  // its stderr stream ended (or a short grace period after exit), so bytes
  // pending at exit are decoded and flushed in order before any callback.
  let exitInfo: ExitInfo | undefined;
  let stderrEnded = false;
  let stderrGraceElapsed = false;
  let stderrGraceTimer: NodeJS.Timeout | undefined;
  let completionDone = false;
  function completeOnce(): void {
    if (completionDone || exitInfo === undefined) return;
    if (!stderrEnded && !stderrGraceElapsed) return;
    completionDone = true;
    if (stderrGraceTimer !== undefined) {
      clearTimeout(stderrGraceTimer);
      stderrGraceTimer = undefined;
    }
    emitLines(decoder.end());
    flushPendingLine();
    const payload = stderrTruncated
      ? (() => {
          const reserved = Buffer.byteLength(STDERR_TRUNCATION_MARKER);
          let tail = Buffer.concat(stderrTail);
          if (tail.length > STDERR_TAIL_MAX_BYTES - reserved) {
            tail = tail.subarray(tail.length - (STDERR_TAIL_MAX_BYTES - reserved));
          }
          return STDERR_TRUNCATION_MARKER + tail.toString("utf8");
        })()
      : Buffer.concat(stderrTail).toString("utf8");
    const info: CrashInfo = { ...exitInfo, stderr: payload };
    // A descendant may still hold the pipe: release it so it cannot keep Node alive.
    if (!stderrEnded && child.stderr && !child.stderr.destroyed) child.stderr.destroy();
    // Unexpected termination is anything not intentionally killed —
    // a nonzero numeric exit OR a signal death. killRequested suppresses
    // both (Stop teardown); clean exits (code 0, no signal) never crash but
    // are reported on their own channel, because the connection is gone.
    const crashed = !killRequested && (exitInfo.signal !== null || (exitInfo.code !== null && exitInfo.code !== 0));
    if (crashed) {
      for (const cb of crashCbs) cb(info);
    } else if (!killRequested) {
      for (const cb of cleanExitCbs) cb(info);
    }
    for (const cb of exitCompleteCbs) cb(info);
  }

  if (child.stderr) {
    child.stderr.on("data", (chunk: Buffer) => {
      if (completionDone) return;
      const before = stderrTailState.bytes;
      appendBoundedTail(stderrTail, stderrTailState, chunk);
      if (before + chunk.length > STDERR_TAIL_MAX_BYTES) stderrTruncated = true;
      emitLines(decoder.write(chunk));
    });
    child.stderr.once("end", () => {
      if (completionDone) return;
      stderrEnded = true;
      completeOnce();
    });
  } else {
    stderrEnded = true;
  }

  exited.then((info) => {
    exitInfo = info;
    if (!completionDone && !stderrEnded && stderrGraceTimer === undefined) {
      stderrGraceTimer = setTimeout(() => {
        stderrGraceTimer = undefined;
        stderrGraceElapsed = true;
        completeOnce();
      }, STDERR_CLOSE_GRACE_MS);
    }
    completeOnce();
  }, () => { /* launch failure remains observable through exited and transport closure */ });

  /** Attaches the two-arm observer once, synchronously at initiation. */
  function observeRetirement(completion: Promise<void>): void {
    const notify = options.onRetired;
    if (retirementObserved || !notify) return;
    retirementObserved = true;
    const observe = (): void => {
      try { notify(); } catch { /* observer errors never disturb retirement */ }
    };
    void completion.then(observe, (error: unknown) => {
      // Rejection is not evidence of absence. A backend that cannot confirm
      // retirement keeps the owner acquired; confirmed failures (no process
      // was ever created) still release it.
      if (!(error instanceof RetirementUnconfirmedError)) observe();
    });
  }

  function kill(): Promise<void> {
    killRequested = true;
    const completion = owned.kill();
    observeRetirement(completion);
    return completion;
  }

  function forceKill(): void {
    // Mark intentional termination before the backend delivers any signal.
    killRequested = true;
    owned.forceKill();
    // Force shares the backend's memoized retirement; joining it without
    // starting one keeps a force-first owner on its immediate path.
    observeRetirement(owned.kill());
  }

  return {
    child,
    mechanism,
    exited,
    kill,
    forceKill,
    onStderrLine(cb) {
      stderrLineCbs.push(cb);
    },
    onCrash(cb) {
      crashCbs.push(cb);
    },
    onCleanExit(cb) {
      cleanExitCbs.push(cb);
    },
    onExitComplete(cb) {
      exitCompleteCbs.push(cb);
    },
  };
}
