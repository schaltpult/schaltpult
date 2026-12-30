// The server this client starts when it was given none. It runs as a child with
// an IPC channel: the server retires every agent and exits when that channel
// closes, so it does not outlive this process, not even after a SIGKILL, unless
// the user asks for that.

import { spawn } from "node:child_process";
import { KEEP_MESSAGE, KEPT_MESSAGE, signInLocally, type LocalServerRecord } from "../util/localServer.js";
import { isolatedRuntimeArgs } from "../util/runtime.js";
import { createServerLink } from "./nodePorts.js";
import { parseLoginLink, UsageError, type LoginLink } from "./options.js";

const START_TIMEOUT_MS = 30_000;
/** Agents get their own grace period inside the server's shutdown. */
const STOP_TIMEOUT_MS = 20_000;
const RELEASE_TIMEOUT_MS = 5000;

export type OwnServer = {
  readonly link: LoginLink;
  readonly exited: Promise<void>;
  /** Resolves when the process is gone; false when it had to be killed. */
  stop(): Promise<boolean>;
  /** Let it outlive this process; false when it did not agree. */
  release(): Promise<boolean>;
};

type OwnServerOptions = {
  /** `dist/server/main.js`. */
  serverPath: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  /** Open file the server's diagnostics go to; the terminal is ours. */
  logFd: number;
  logPath: string;
};

export async function startOwnServer(options: OwnServerOptions): Promise<OwnServer> {
  const child = spawn(process.execPath, [...isolatedRuntimeArgs(), options.serverPath, "--host", "127.0.0.1", "--port", "0", ...options.args], {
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

  async function release(): Promise<boolean> {
    if (gone || !child.connected) return false;
    const agreed = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), RELEASE_TIMEOUT_MS);
      child.on("message", message => { if (message === KEPT_MESSAGE) { clearTimeout(timer); resolve(true); } });
      child.send(KEEP_MESSAGE, error => { if (error !== null) { clearTimeout(timer); resolve(false); } });
      void exited.then(() => { clearTimeout(timer); resolve(false); });
    });
    if (!agreed) return false;
    child.disconnect();
    child.stdout!.destroy();
    child.unref();
    return true;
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
    throw new UsageError(`The Schaltpult server did not start.${options.args.some(arg => arg === "--host" || arg === "--port") ? " Check that --host is an address of this computer and that --port is free." : ""} Details: ${options.logPath}`);
  }
  return { link, exited, stop, release };
}

/** Stop a server of the same user that this client joined. It proves the key
 * first, so the process id is its own and not one used again after a crash. */
export async function stopLocalServer(find: () => Promise<LocalServerRecord | undefined>, origin: string): Promise<string | undefined> {
  const record = await find();
  if (record === undefined || record.origin !== origin || await signInLocally(record, createServerLink(origin).http) !== "joined") return "The server was not found any more.";
  const { pid } = record;
  if (pid === undefined) return "This server is too old to be stopped from here. Stop it where it was started.";
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    // It ended by itself since it answered.
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return undefined;
    throw error;
  }
  const end = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < end) {
    try { process.kill(pid, 0); } catch { return undefined; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return "The server was asked to stop and is still busy with it.";
}
