// The one place that starts git. Callers pass the commands; what holds for every
// one of them is here. Only `worktreeManager.ts` passes commands that write.

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { fieldsOf } from "../util/guards.js";

export type GitResult =
  | { readonly kind: "ok"; readonly out: Buffer }
  | { readonly kind: "exit"; readonly stderr: string }
  | { readonly kind: "missing" }
  /** Took too long or wrote too much. */
  | { readonly kind: "limit" };

export type RunGit = (directory: string, args: readonly string[], options?: { readonly input?: string; readonly maxBytes?: number; readonly timeoutMs?: number }) => Promise<GitResult>;

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_STDERR = 4_096;

/** A server started from a git hook must not hand on that hook's repository. */
function gitEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => {
    const upper = name.toUpperCase();
    return !upper.startsWith("GIT_") || upper.startsWith("GIT_CONFIG");
  }));
  return {
    ...kept,
    // Without it `git status` writes the index and can block a command of the user or the agent.
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    // The messages are read.
    LC_ALL: "C",
  };
}

export function createRunGit(limits: { readonly timeoutMs?: number; readonly command?: string } = {}): RunGit {
  return (directory, args, { input, maxBytes = MAX_BYTES, timeoutMs } = {}) => new Promise(resolve => {
    let settled = false;
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    // `-C` and not `cwd`: a missing directory is git's error, not a missing git.
    // Windows looks for a program in `cwd` first, and a project can hold a git.exe.
    const child = spawn(limits.command ?? "git", ["-c", "core.fsmonitor=false", "-C", directory, ...args], {
      cwd: tmpdir(), env: gitEnvironment(process.env), windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    const done = (result: GitResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (result.kind === "limit") {
        child.kill("SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
      }
      resolve(result);
    };
    const timer = setTimeout(() => done({ kind: "limit" }), timeoutMs ?? limits.timeoutMs ?? TIMEOUT_MS);
    child.on("error", error => done(fieldsOf(error).code === "ENOENT" ? { kind: "missing" } : { kind: "exit", stderr: "git could not be started" }));
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) done({ kind: "limit" });
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => { if (stderr.length < MAX_STDERR) stderr += chunk.toString("utf8"); });
    child.stdin.on("error", () => { /* git ended before it read everything */ });
    child.stdin.end(input ?? "");
    child.on("close", code => done(code === 0 ? { kind: "ok", out: Buffer.concat(chunks) } : { kind: "exit", stderr: stderr.slice(0, MAX_STDERR) }));
  });
}
