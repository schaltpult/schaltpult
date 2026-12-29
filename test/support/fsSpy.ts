// 55-04/55-09: the filesystem spy shared by the upload refusal evidence. It
// wraps the CommonJS fs/fs-promises objects BEFORE startStandalone so the real
// server process uses the wrapped functions; a caller proves it is live with a
// positive control. Only first-string-argument calls carrying a sentinel token
// are recorded (a hit means a client-supplied string reached the filesystem).
import assert from "node:assert/strict";
import { statSync } from "node:fs";

export const READ_FUNCTIONS = [
  "stat", "lstat", "open", "opendir", "readdir", "readFile", "realpath", "access", "readlink", "createReadStream",
  "statSync", "lstatSync", "openSync", "opendirSync", "readdirSync", "readFileSync", "realpathSync", "accessSync", "readlinkSync", "createReadStreamSync",
] as const;

export type FsSpy = { calls: string[]; install(): void; restore(): void };

const firstArgString = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (value instanceof URL) return value.href;
  return "";
};

export function installFsSpy(token: string): FsSpy {
  const calls: string[] = [];
  const saved: Array<{ object: Record<string, unknown>; key: string; method: unknown }> = [];
  const objects: Array<Record<string, unknown>> = [require("node:fs") as Record<string, unknown>, require("node:fs/promises") as Record<string, unknown>];
  return {
    calls,
    install() {
      for (const object of objects) {
        for (const key of READ_FUNCTIONS) {
          const method = object[key];
          if (typeof method !== "function") continue;
          saved.push({ object, key, method });
          object[key] = function (...args: unknown[]): unknown {
            const arg = firstArgString(args[0]);
            if (arg.includes(token)) calls.push(`${key}:${arg}`);
            return (method as (...inner: unknown[]) => unknown).apply(this, args);
          };
        }
      }
    },
    restore() {
      for (const entry of saved) entry.object[entry.key] = entry.method;
    },
  };
}

/** Positive control: one `statSync` on `path` must be recorded by the live spy. */
export function expectFsSpyLive(spy: FsSpy, path: string): void {
  const before = spy.calls.length;
  try { statSync(path); } catch { /* a nonexistent path is fine */ }
  assert.equal(spy.calls.length, before + 1, "fs spies observed the positive control");
}
