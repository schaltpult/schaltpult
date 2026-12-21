// Reset-all for the standalone server: file deletion over named files only, the
// single-flight controller that drives the shared step sequencer, and the exit
// codes of the restart protocol (10.6). Spec: sections 10.2 and 10.5-10.7.

import { lstat, readdir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  createResetGate,
  isResetPhrase,
  runReset,
  type ResetCollector,
  type ResetOutcome,
  type ResetSurface,
} from "../application/resetAll.js";
import {
  STATE_DIR_RESET_FILES,
  normalizeStateDir,
  type StateDirInput,
} from "./agentDefinitionStoreSupport.js";
import { settingsPathFor } from "./settingsStore.js";
import type { Log } from "../util/log.js";

/** A child that wants the wrapper to respawn it exits with this code. */
export const RESET_RESTART_EXIT_CODE = 75;
/** The restart failed; the data reset itself has happened. */
export const RESET_STOPPED_EXIT_CODE = 76;

/** The browser keys' reset copy (host-specific scope text for the shared builder). */
export const SERVER_RESET_UP_FRONT =
  "The Schaltpult server restarts at the end. If the restart fails, the server stops and you have to start it again.";

export type ResetTargets = {
  /** [directory, file name] pairs, deleted by name only. */
  files: ReadonlyArray<{ dir: string; name: string }>;
  /** Present when the state dir could not be resolved. */
  stateDirError?: string;
};

/** The files reset-all removes: config dir (the --config file and its sibling
 * settings.json) and the named state-dir documents. */
export function resetTargets(configPath: string, stateDirInput: StateDirInput): ResetTargets {
  const configDir = dirname(configPath);
  const settingsPath = settingsPathFor(configPath);
  const files: Array<{ dir: string; name: string }> = [
    { dir: configDir, name: basename(configPath) },
    { dir: dirname(settingsPath), name: basename(settingsPath) },
  ];
  const resolved = normalizeStateDir(stateDirInput);
  if (!resolved.ok) return { files, stateDirError: resolved.detail };
  for (const name of STATE_DIR_RESET_FILES) files.push({ dir: resolved.stateDir, name });
  return { files };
}

/** The directories whose writes the latch must drop. */
export function resetLatchDirs(configPath: string, stateDirInput: StateDirInput): string[] {
  const dirs = new Set<string>([dirname(configPath), dirname(settingsPathFor(configPath))]);
  const resolved = normalizeStateDir(stateDirInput);
  if (resolved.ok) dirs.add(resolved.stateDir);
  return [...dirs];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Leftover atomic-write temp files of one named file: `.<name>.<pid>.<hex>.tmp`. */
export function tempNamePattern(name: string): RegExp {
  return new RegExp(`^\\.${escapeRegExp(name)}\\.\\d+\\.[0-9a-f]+\\.tmp$`);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : undefined;
}

/** Delete the named files (ENOENT is success; a symlink is unlinked, its target kept)
 * and their leftover temp files. */
export function createFileSurface(targets: ResetTargets, log: Log): ResetSurface {
  return {
    name: "files",
    async clear(collector: ResetCollector): Promise<void> {
      if (targets.stateDirError !== undefined) {
        for (const name of STATE_DIR_RESET_FILES) {
          collector.fail("files", name, `state dir unusable: ${targets.stateDirError}`);
        }
      }
      const unlinkOne = async (path: string): Promise<void> => {
        try {
          const symlink = (await lstat(path)).isSymbolicLink();
          await unlink(path);
          log.info(symlink ? `reset: removed symlink ${path} (its target is kept)` : `reset: removed ${path}`);
        } catch (error) {
          if (errorCode(error) === "ENOENT") return;
          collector.fail("files", path, error);
        }
      };
      const dirListings = new Map<string, string[] | undefined>();
      for (const { dir, name } of targets.files) {
        await unlinkOne(join(dir, name));
        if (!dirListings.has(dir)) {
          try {
            dirListings.set(dir, await readdir(dir));
          } catch {
            dirListings.set(dir, undefined);
          }
        }
        const pattern = tempNamePattern(name);
        for (const entry of dirListings.get(dir) ?? []) {
          if (pattern.test(entry)) await unlinkOne(join(dir, entry));
        }
      }
    },
  };
}

export type ServerResetDeps = {
  targets: ResetTargets;
  /** Step 1: one-way persistence latch (writes are dropped from now on). */
  latch(): void;
  /** Step 2: await every write that started before the latch. */
  drain(): Promise<void>;
  /** Step 3: stop live chats and discovery WITHOUT flushing stores. */
  quiesce(): Promise<void>;
  /** Step 5: tell every tab (initiator marked) and wait up to ~2 s for the sockets. */
  broadcast(origin: unknown, outcome: ResetOutcome): Promise<void>;
  /** Step 6: restart the process; rejecting means the restart failed (stop). */
  restart(): Promise<void>;
  /** Called when the restart failed: stop with RESET_STOPPED. */
  stop(reason: string): void;
  log: Log;
};

export type ServerResetRefusal = "reset in progress" | "phrase mismatch";

export type ServerReset = {
  /** The server is the guard: re-checks the phrase with the shared function. */
  start(phrase: unknown, origin: unknown): { accepted: true } | { accepted: false; reason: ServerResetRefusal };
  /** True from acceptance on: other mutating intents are refused. */
  active(): boolean;
  /** Resolves when the whole reset (including restart/stop) has run. */
  done(): Promise<ResetOutcome | undefined>;
};

export function createServerReset(deps: ServerResetDeps): ServerReset {
  const gate = createResetGate();
  let finished: Promise<ResetOutcome | undefined> = Promise.resolve(undefined);
  return {
    active: () => gate.busy(),
    done: () => finished,
    start(phrase, origin) {
      if (gate.busy()) return { accepted: false, reason: "reset in progress" };
      if (!isResetPhrase(phrase)) return { accepted: false, reason: "phrase mismatch" };
      gate.tryEnter(); // never released: the process restarts or stops
      let restartError: unknown;
      finished = runReset({
        log: deps.log,
        latch: () => deps.latch(),
        drain: () => deps.drain(),
        quiesce: () => deps.quiesce(),
        surfaces: [createFileSurface(deps.targets, deps.log)],
        report: (outcome) => deps.broadcast(origin, outcome),
        restart: async () => {
          try {
            await deps.restart();
          } catch (error) {
            restartError = error;
          }
        },
      }).then(
        (outcome) => {
          if (restartError !== undefined) {
            deps.stop(restartError instanceof Error ? restartError.message : String(restartError));
          }
          return outcome;
        },
        () => undefined,
      );
      return { accepted: true };
    },
  };
}
