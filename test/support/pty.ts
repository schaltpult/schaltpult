// Real PTY driver for the terminal-client process suite: one place builds the
// `script` invocation and base environment, and the returned handle collects
// output and polls for screen conditions.
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { waitForAsync } from "./waitFor.js";

export const PTY_ROWS = 24;
export const PTY_COLS = 100;

export type PtyTuiOptions = {
  stateDir: string;
  config: string;
  /** Extra CLI arguments appended to the main entry (already shell-quoted). */
  args?: string;
  env?: Record<string, string>;
  rows?: number;
  cols?: number;
  /** Default: the compiled `dist-test/src/tui/main.js`. */
  main?: string;
};

export const ptyMain = (): string => join(process.cwd(), "dist-test/src/tui/main.js");

/** The `script` invocation that gives the TUI a pseudo-terminal. */
export function ptyTuiCommand(options: Pick<PtyTuiOptions, "args" | "rows" | "cols" | "main"> = {}): { command: string; args: string[] } {
  const rows = options.rows ?? PTY_ROWS;
  const cols = options.cols ?? PTY_COLS;
  const main = options.main ?? ptyMain();
  const extra = options.args === undefined || options.args === "" ? "" : ` ${options.args}`;
  return {
    command: "script",
    args: ["-qfec", `stty rows ${rows} cols ${cols}; exec "${process.execPath}" "${main}"${extra}`, "/dev/null"],
  };
}

/** The base environment every terminal-process spawn shares. */
export function ptyTuiEnv(options: Pick<PtyTuiOptions, "stateDir" | "config" | "env">): NodeJS.ProcessEnv {
  return {
    ...process.env,
    SCHALTPULT_STATE_DIR: options.stateDir,
    SCHALTPULT_CONFIG: options.config,
    TERM: "xterm-256color",
    SHELL: "/bin/sh",
    ...options.env,
  };
}

export type PtyTui = {
  child: ChildProcess;
  output(): string;
  clearOutput(): void;
  write(input: string): void;
  waitFor(predicate: (output: string) => boolean, what: () => string, timeoutMs?: number): Promise<void>;
};

export function spawnPtyTui(options: PtyTuiOptions): PtyTui {
  const { command, args } = ptyTuiCommand(options);
  const child = spawn(command, args, {
    env: ptyTuiEnv(options),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
  return {
    child,
    output: () => output,
    clearOutput: () => { output = ""; },
    write: input => { child.stdin!.write(input); },
    waitFor: (predicate, what, timeoutMs = 25_000) =>
      waitForAsync(() => predicate(output), what, timeoutMs),
  };
}
