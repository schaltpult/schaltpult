// The server this client starts when it was given none. It runs as a child with
// an IPC channel: the server retires every agent and exits when that channel
// closes, so it cannot outlive this process, not even after a SIGKILL.

import { spawn } from "node:child_process";
import { parseLoginLink, UsageError, type LoginLink } from "./options.js";

const START_TIMEOUT_MS = 30_000;
/** Agents get their own grace period inside the server's shutdown. */
const STOP_TIMEOUT_MS = 20_000;

export type OwnServer = {
  readonly link: LoginLink;
  readonly exited: Promise<void>;
  /** Resolves when the process is gone; false when it had to be killed. */
  stop(): Promise<boolean>;
};

export type OwnServerOptions = {
  /** `dist/server/main.js`. */
  serverPath: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  /** Open file the server's diagnostics go to; the terminal is ours. */
  logFd: number;
  logPath: string;
};

export async function startOwnServer(options: OwnServerOptions): Promise<OwnServer> {
  const child = spawn(process.execPath, [options.serverPath, "--host", "127.0.0.1", "--port", "0", ...options.args], {
    env: options.env,
    // Outside the terminal's process group: Ctrl+C in the user's editor is not
    // for the server. The IPC channel still ends it with this client.
    detached: true,
    stdio: ["ignore", "pipe", options.logFd, "ipc"],
  });
  let gone = false;
  const exited = new Promise<void>(resolve => {
    const done = (): void => { gone = true; resolve(); };
    child.once("exit", done);
    child.once("error", done);
  });

  async function stop(): Promise<boolean> {
    if (gone) return true;
    child.kill("SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), STOP_TIMEOUT_MS); });
    const clean = await Promise.race([exited.then(() => true), late]);
    clearTimeout(timer);
    if (!clean) {
      child.kill("SIGKILL");
      await exited;
    }
    return clean;
  }

  const link = await new Promise<LoginLink | undefined>(resolve => {
    let buffered = "";
    const timer = setTimeout(() => resolve(undefined), START_TIMEOUT_MS);
    const settle = (value: LoginLink | undefined): void => { clearTimeout(timer); resolve(value); };
    child.stdout!.setEncoding("utf8");
    // The pipe stays drained for the server's lifetime. Its first lines carry
    // the login link, so nothing read here is ever logged.
    child.stdout!.on("data", (chunk: string) => {
      if (buffered.length > 65_536) return;
      buffered += chunk;
      for (const line of buffered.split("\n").slice(0, -1)) {
        const found = parseLoginLink(line);
        if (found !== undefined) settle(found);
      }
    });
    void exited.then(() => settle(undefined));
  });
  if (link === undefined) {
    await stop();
    throw new UsageError(`The Schaltpult server did not start. Details: ${options.logPath}`);
  }
  return { link, exited, stop };
}
