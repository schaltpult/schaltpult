import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import type { AgentDefinition, ExitInfo, OwnedProcess } from "../connection/spawnTypes.js";

export function windowsBridgePath(): string {
  const local = join(__dirname, "windowsBridge.ps1");
  if (existsSync(local)) return local;
  const bundled = join(__dirname, "processTree", "windowsBridge.ps1");
  if (existsSync(bundled)) return bundled;
  const compiledSource = join(__dirname, "../../../src/processTree/windowsBridge.ps1");
  if (existsSync(compiledSource)) return compiledSource;
  throw new Error("Windows process ownership helper asset is missing");
}

/** Concrete backend type; force is the required immediate job retirement. */
export type WindowsOwnedProcess = OwnedProcess;

/** Raw bytes per `input` request. The helper's JSON parser rejects lines over
 * 2,097,152 characters, and one prompt frame can carry several megabytes. */
const INPUT_CHUNK_BYTES = 512 * 1024;

export type WindowsHelper = {
  command: string;
  args(pipeName: string): string[];
};

function defaultWindowsHelper(): WindowsHelper {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error("Windows process ownership requires SystemRoot");
  const command = join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  return {
    command,
    args: (pipeName) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", windowsBridgePath(), pipeName],
  };
}

/** `helper` exists so the control protocol is executable off Windows. */
export function launchWindows(
  agentDefinition: AgentDefinition,
  cwd: string,
  env: NodeJS.ProcessEnv,
  helper: WindowsHelper = defaultWindowsHelper(),
): WindowsOwnedProcess {
  const pipeName = `acpgui-${randomUUID()}`;
  const child = spawn(helper.command, helper.args(pipeName), {
    shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const rawOutput = child.stdout!;
  const rawError = child.stderr!;
  // Inherited stdin is lifetime-only; data EOF must not release ownership.
  const lifetime = child.stdin!;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  child.stdout = stdout;
  child.stderr = stderr;
  let control: Socket | undefined;
  let helperClosed = false;
  let retiring = false;
  let readySettled = false;
  let closedSettled = false;
  let forceRequested = false;
  let retry: NodeJS.Timeout | undefined;
  let sawExit = false;
  let resolveExit!: (info: ExitInfo) => void;
  let rejectExit!: (error: Error) => void;
  const exited = new Promise<ExitInfo>((resolve, reject) => { resolveExit = resolve; rejectExit = reject; });
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      void ready.then(() => {
        const socket = control!;
        let offset = 0;
        const next = (error?: Error | null): void => {
          if (error || offset >= chunk.length) { callback(error); return; }
          const part = chunk.subarray(offset, offset + INPUT_CHUNK_BYTES);
          offset += part.length;
          socket.write(JSON.stringify({ type: "input", data: part.toString("base64") }) + "\n", next);
        };
        next();
      }).catch(callback);
    },
    final(callback) {
      void ready.then(() => {
        control!.write('{"type":"inputEnd"}\n', callback);
      }).catch(callback);
    },
  });
  child.stdin = stdin;
  let resolveClosed!: () => void;
  let rejectClosed!: (error: Error) => void;
  const closed = new Promise<void>((resolve, reject) => {
    resolveClosed = () => { closedSettled = true; resolve(); };
    rejectClosed = (error) => { closedSettled = true; reject(error); };
  });
  // Failures remain observable through exited/kill without unhandled rejections.
  void ready.catch(() => { /* surfaced through exited/kill; this only marks it handled */ });
  void closed.catch(() => { /* surfaced through exited/kill; this only marks it handled */ });
  let failure: Error | undefined;
  function clearRetry(): void {
    if (retry !== undefined) { clearTimeout(retry); retry = undefined; }
  }
  function fail(error: Error): void {
    failure ??= error;
    clearRetry();
    rejectReady(failure);
    rejectExit(failure);
    rejectClosed(failure);
    rawOutput.unpipe(stdout);
    rawError.unpipe(stderr);
    stdout.end();
    stderr.end();
    rawOutput.resume();
    rawError.resume();
    child.kill();
  }
  child.once("error", fail);
  function finishHelper(): void {
    clearRetry();
    if (retiring && failure === undefined) resolveClosed();
    else fail(new Error("Windows process ownership helper exited without retirement acknowledgment"));
    if (!sawExit) rejectExit(new Error("Windows agent exited without exit information"));
  }
  child.once("close", () => {
    helperClosed = true;
    lifetime.destroy();
    // Drain private control before interpreting helper death; stdio is independent.
    if (!control || control.destroyed) finishHelper();
    else control.once("close", finishHelper);
  });
  function attach(): void {
    if (helperClosed || failure) return;
    const socket = connect(`\\\\.\\pipe\\${pipeName}`);
    let connected = false;
    socket.once("connect", () => {
      connected = true;
      control = socket;
      socket.write(JSON.stringify({ command: agentDefinition.command, args: agentDefinition.args ?? [], cwd, env }) + "\n");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      // The helper must compile and create the private pipe before connection.
      if (!connected && (error.code === "ENOENT" || error.code === "ECONNREFUSED")) {
        if (forceRequested) return;
        retry = setTimeout(attach, 10);
        retry.unref();
      } else if (!retiring) fail(error);
    });
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      text += chunk;
      let index: number;
      while ((index = text.indexOf("\n")) !== -1) {
        const line = text.slice(0, index);
        text = text.slice(index + 1);
        try {
          const message = JSON.parse(line) as { type: string; code?: number; error?: string };
          if (message.type === "ready") {
            readySettled = true;
            rawOutput.pipe(stdout);
            rawError.pipe(stderr);
            resolveReady();
          }
          else if (message.type === "exit" && Number.isInteger(message.code)) {
            sawExit = true;
            resolveExit({ code: message.code!, signal: null });
          } else if (message.type === "retiring") retiring = true;
          else if (message.type === "inputError") stdin.destroy(new Error(`Windows agent input: ${message.error}`));
          else if (message.type === "error") fail(new Error(`Windows process ownership: ${message.error}`));
          else fail(new Error("Invalid Windows ownership control message"));
        } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
      }
    });
    socket.once("close", () => {
      if (connected && !retiring && !helperClosed) fail(new Error("Windows ownership control disconnected"));
    });
  }
  attach();
  let retirement: Promise<void> | undefined;
  function kill(): Promise<void> {
    retirement ??= ready.then(() => {
      if (retiring || forceRequested) return closed;
      if (!control || control.destroyed) throw new Error("Windows ownership control unavailable");
      control.write('{"type":"stop"}\n');
      return closed;
    });
    return retirement;
  }
  function forceKill(): void {
    if (forceRequested) return;
    forceRequested = true;
    clearRetry();
    if (failure !== undefined || helperClosed || closedSettled) return;
    if (readySettled && control !== undefined && !control.destroyed) {
      control.write('{"type":"force"}\n');
      return;
    }
    // Before readiness (or after control loss) a control frame would queue
    // behind startup: close the helper lifetime now so its owner-loss path
    // retires the job synchronously instead of waiting for this settlement.
    lifetime.destroy();
  }
  return { child, exited, kill, forceKill };
}
