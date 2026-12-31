// Entry of the terminal client: arguments, log file, signals, exit code.

import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { format } from "node:util";
import { MAX_CLIENT_IMAGE_BYTES } from "../attachments/limits.js";
import { ProcessTerminal } from "@earendil-works/pi-tui";
import { readLocalServer } from "../util/localServer.js";
import { isolatedRuntimeArgs } from "../util/runtime.js";
import { resolveStateDir } from "../util/stateDir.js";
import { createApp } from "./app.js";
import { desktopClipboardProgram, readDesktopImage } from "./desktopClipboard.js";
import { LOGIN_URL_VARIABLE, parseOptions, USAGE, UsageError, type Options } from "./options.js";
import { startOwnServer, stopLocalServer } from "./ownServer.js";
import { takeStartLock } from "./startLock.js";
import { createTheme } from "./theme.js";
import { changeTuiKeys, prepareTuiSettings, readTuiSettings } from "./tuiSettings.js";

const EDITOR_SIGNAL_MS = 1000;
const SERVER_PATH = resolve(__dirname, "../server/main.js");

function readOptions(): Options {
  try {
    return parseOptions(process.argv.slice(2), process.env, process.cwd());
  } finally {
    // The link is a credential: no child process may inherit it.
    delete process.env[LOGIN_URL_VARIABLE];
  }
}

function fail(text: string, code = 1): never {
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

/** The user's editor may be a command with arguments, as git allows. */
function editFile(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", `${process.env.VISUAL || process.env.EDITOR || "vi"} "$1"`, "sh", path], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", code => code === 127 ? reject(new Error("the command was not found (set EDITOR)")) : resolve());
  });
}

const readClipboardImage = (): Promise<Buffer | undefined> => readDesktopImage(desktopClipboardProgram(process.env), MAX_CLIENT_IMAGE_BYTES);

/** The desktop's link opener, when this terminal is on the user's own desktop. */
function desktopOpener(env: NodeJS.ProcessEnv): string | undefined {
  if (env.SSH_CONNECTION) return undefined;
  if (process.platform === "darwin") return "/usr/bin/open";
  if (!(env.WAYLAND_DISPLAY || env.DISPLAY)) return undefined;
  return (env.PATH ?? "").split(delimiter).filter(isAbsolute).map(directory => join(directory, "xdg-open")).find(existsSync);
}

/** The server's own credential setup, on this terminal. */
function setAuth(args: readonly string[]): void {
  const child = spawn(process.execPath, [...isolatedRuntimeArgs(), SERVER_PATH, ...args], { stdio: "inherit" });
  child.on("error", error => fail(`The credential setup did not start: ${error.message}`));
  child.on("exit", code => { process.exitCode = code ?? 1; });
}

function main(): void {
  let options: Options;
  try {
    options = readOptions();
  } catch (error) {
    if (error instanceof UsageError) fail(`${error.message}\nTry --help.`, 2);
    throw error;
  }
  if (options.kind === "help") {
    process.stdout.write(USAGE);
    return;
  }
  if (options.kind === "setAuth") return setAuth(options.serverArgs);
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail("schaltpult-tui needs an interactive terminal.", 2);
  const state = resolveStateDir(process.env);
  if (state.kind === "error") fail(state.detail, 2);
  const logPath = join(state.stateDir, "tui.log");
  const openLog = (): number => {
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    return openSync(logPath, "a", 0o600);
  };
  const log = (text: string): void => {
    try {
      const fd = openLog();
      appendFileSync(fd, `${new Date().toISOString()} ${text}\n`);
      closeSync(fd);
    } catch { /* Without a log the client still works. */ }
  };
  // The screen belongs to the client while it runs; a stray line would tear it.
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    console[level] = (...args: unknown[]) => log(`${level}: ${format(...args)}`);
  }

  const settingsPath = join(state.stateDir, "tui-settings.json");
  const settings = readTuiSettings(settingsPath);
  for (const problem of settings.problems) log(`${settingsPath}: ${problem}`);

  const opener = desktopOpener(process.env);
  /** The editor has the terminal, so its Ctrl+C is not for this client. Both get
   * the signal, and the editor's end can be seen first. Later a Ctrl+C is a key. */
  let editing = false;
  let editorEnded = -Infinity;
  const edit = async (path: string): Promise<void> => {
    editing = true;
    try { await editFile(path); } finally { editing = false; editorEnded = performance.now(); }
  };
  const app = createApp({
    terminal: new ProcessTerminal(),
    theme: createTheme(process.env, settings.colors),
    keys: settings.keys,
    ...(settings.problems.length === 0 ? {} : { notice: `${settingsPath}: ${settings.problems.join(" ")}` }),
    ...(options.choose === true ? { choose: true } : {}),
    target: options.target,
    ...(options.project === undefined ? {} : { project: options.project }),
    cwd: process.cwd(),
    findServer: () => readLocalServer(state.stateDir),
    startServer: async args => {
      const logFd = openLog();
      try {
        return await startOwnServer({ serverPath: SERVER_PATH, args, env: process.env, logFd, logPath });
      } finally {
        closeSync(logFd);
      }
    },
    stopServer: origin => stopLocalServer(() => readLocalServer(state.stateDir), origin),
    ...(opener === undefined ? {} : {
      openBrowser: url => {
        const child = spawn(opener, [url], { detached: true, stdio: "ignore" });
        child.on("error", error => log(`${opener}: ${format(error)}`));
        child.unref();
      },
    }),
    lockStart: () => takeStartLock(state.stateDir),
    editFile: edit,
    editSettings: async () => {
      prepareTuiSettings(settingsPath);
      await edit(settingsPath);
      const { keys, problems } = readTuiSettings(settingsPath);
      return { keys, ...(problems.length === 0 ? {} : { notice: `${settingsPath}: ${problems.join(" ")}` }) };
    },
    changeKeys: changes => changeTuiKeys(settingsPath, changes),
    ...(process.env.SSH_CONNECTION || !(process.env.WAYLAND_DISPLAY || process.env.DISPLAY) ? {} : { readClipboardImage }),
    keptTextsPath: join(state.stateDir, "tui-unsent.json"),
    viewSettingsPath: join(state.stateDir, "tui-view.json"),
    log,
    ended: (problem, notice) => {
      if (problem !== undefined) fail(`${problem}\nLog: ${logPath}`);
      if (notice !== undefined) process.stdout.write(`${notice}\n`);
      process.exit(0);
    },
  });

  let crashed = false;
  const crash = (error: unknown): void => {
    log(`crash: ${format(error)}`);
    if (crashed) process.exit(1); // pi-tui restores the terminal on exit
    crashed = true;
    app.quit("The terminal client failed.").catch(() => process.exit(1));
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (signal === "SIGINT" && (editing || performance.now() - editorEnded < EDITOR_SIGNAL_MS)) return;
      app.quit().catch(crash);
    });
  }
  app.start();
}

main();
