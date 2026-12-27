// One server per state directory: every store keeps its document in memory and
// writes it whole, so a second server would undo what the first one saved, a
// withdrawn consent included. The lock is a file with the owner's process; one
// that a crashed server left is recognised and replaced.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../util/errorMessage.js";
import { fieldsOf } from "../util/guards.js";
import { readLocalServer } from "../util/localServer.js";
import type { Log } from "../util/log.js";
import { normalizeStateDir, type StateDirInput } from "./agentDefinitionStoreSupport.js";

export const STATE_DIR_LOCK_FILE = "server.lock";
/** An empty file belongs to an owner that is about to write into it. */
const EMPTY_MS = 5_000;

export class StateDirInUseError extends Error {
  override readonly name = "StateDirInUseError";
}

type Owner = { pid: number; token: string; started?: string };

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
/** The locks this process holds, by token: its own number says nothing after a crash and a restart. */
const held = new Set<string>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) === "EPERM";
  }
}

/** When a process started: numbers are given out again, a start time is not. Undefined when the system does not say. */
function startOf(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      return ticks === undefined ? undefined : `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${ticks}`;
    }
    if (process.platform === "win32") return undefined;
    const text = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

function ownerOf(text: string): Owner | undefined {
  try {
    const { pid, token, started } = fieldsOf(JSON.parse(text));
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || typeof token !== "string") return undefined;
    return { pid, token, ...(typeof started === "string" ? { started } : {}) };
  } catch {
    return undefined;
  }
}

function runs(owner: Owner): boolean {
  if (owner.pid === process.pid) return held.has(owner.token);
  if (!alive(owner.pid)) return false;
  const started = owner.started === undefined ? undefined : startOf(owner.pid);
  return started === undefined || started === owner.started;
}

/** Removes a lock whose owner is gone. Another server may have replaced it meanwhile: its lock goes back. */
function removeStale(path: string, text: string): void {
  const aside = `${path}.${randomUUID()}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return;
    throw error;
  }
  try {
    if (readFileSync(aside, "utf8") !== text) linkSync(aside, path);
  } finally {
    unlinkSync(aside);
  }
}

/** Takes the lock or throws `StateDirInUseError`. The answer gives it back. */
export async function lockStateDir(input: StateDirInput, log: Pick<Log, "warn">): Promise<() => void> {
  const resolved = normalizeStateDir(input);
  if (!resolved.ok) return () => {}; // Nothing is stored without a state directory.
  const { stateDir } = resolved;
  const path = join(stateDir, STATE_DIR_LOCK_FILE);
  const token = randomUUID();
  const started = startOf(process.pid);
  const mine = JSON.stringify({ pid: process.pid, token, ...(started === undefined ? {} : { started }) } satisfies Owner);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      const file = openSync(path, "wx", 0o600);
      try { writeSync(file, mine); } finally { closeSync(file); }
      held.add(token);
      return () => {
        held.delete(token);
        try { if (readFileSync(path, "utf8") === mine) unlinkSync(path); } catch { /* It is gone already. */ }
      };
    } catch (error) {
      if (codeOf(error) !== "EEXIST") {
        // A directory that takes no lock takes no documents either.
        log.warn(`server: ${stateDir} cannot be locked against a second server: ${errorMessage(error)}`);
        return () => {};
      }
    }
    let text: string;
    let age: number;
    try {
      text = readFileSync(path, "utf8");
      age = Date.now() - statSync(path).mtimeMs;
    } catch (error) {
      if (codeOf(error) === "ENOENT") continue;
      throw error;
    }
    const owner = ownerOf(text);
    if (owner === undefined ? age < EMPTY_MS : runs(owner)) {
      const other = await readLocalServer(stateDir);
      const name = [other?.origin, owner === undefined ? undefined : `process ${owner.pid}`].filter(part => part !== undefined).join(", ");
      throw new StateDirInUseError(`Another Schaltpult server${name === "" ? "" : ` (${name})`} already uses ${stateDir}. Two servers would overwrite each other's data. Use or stop that one, or give this one its own SCHALTPULT_STATE_DIR.${owner?.started === undefined ? ` If no server is running, delete ${path}.` : ""}`);
    }
    removeStale(path, text);
  }
  throw new StateDirInUseError(`${stateDir} is being taken by other Schaltpult servers. Try again.`);
}
