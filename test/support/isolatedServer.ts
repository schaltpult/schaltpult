// Starts the real standalone server on a private state root. A test that boots
// without a stateDir resolves the developer's real state root
// (~/.local/state/schaltpult); a project select then persists there, which is
// how the pagehide beacon suite left one `acp-beacon-*` recents row per run.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone, type ServerOptions } from "../../src/server/server.js";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { waitForChatReady as waitForChatReadyIn, createMarkerReader, createWaitForMarker } from "./serverWaits.js";
import { loginCookie, selectFreshProject, selectProject, type SelectedProject } from "./standaloneApi.js";
import { connectClient, type ConnectOptions, type WsClient } from "./wsClient.js";
import { disposable } from "./dispose.js";
import { projectDirIn } from "./tempDir.js";

type StandaloneRuntime = Awaited<ReturnType<typeof startStandalone>>;

export type IsolatedPaths = {
  root: string;
  stateDir: string;
  /** A fresh realpath project directory inside the private root. */
  projectDir(prefix?: string): Promise<string>;
};

export type IsolatedStandaloneOptions = Omit<ServerOptions, "stateDir" | "config"> & {
  config?: ServerOptions["config"] | ((paths: IsolatedPaths) => Promise<ServerOptions["config"]> | ServerOptions["config"]);
  /** Files and directories created inside the private root before the server starts. */
  prepare?(paths: IsolatedPaths): Promise<void> | void;
  /** Prefix of the private temp root (default `acp-server-`). */
  tmpPrefix?: string;
  /** Caller-owned root: it is neither removed on dispose nor on a failed setup. */
  root?: string;
};

export type StandaloneRun = { code: number | null; signal: NodeJS.Signals | null; stderr: string };

/** Spawns the standalone server entry on a private state root, waits for its
 *  first stdout data, sends `signal` and resolves on exit. A throw kills the
 *  child and removes the root before rethrowing. */
export async function runStandalone(
  args: string[],
  signal: NodeJS.Signals,
  opts: { tmpPrefix?: string } = {},
): Promise<StandaloneRun> {
  const root = await mkdtemp(join(tmpdir(), opts.tmpPrefix ?? "acp-standalone-"));
  const child = spawn(process.execPath, [join(__dirname, "..", "..", "src", "server", "main.js"), ...args], {
    env: { ...process.env, SCHALTPULT_STATE_DIR: root },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const exited = once(child, "exit");
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    await once(child.stdout, "data");
    child.kill(signal);
    const [code, exitedSignal] = await exited;
    return { code, signal: exitedSignal, stderr };
  } finally {
    child.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
}

export type IsolatedServer = Omit<StandaloneRuntime, "dispose"> & {
  root: string;
  stateDir: string;
  /** A fresh realpath project directory inside the private root. */
  projectDir(prefix?: string): Promise<string>;
  /** Every live chat of every project's registry. */
  chats(): ChatRegistryEntry[];
  /** Waits until `chatId`'s aggregate reports lifecycle phase `ready`. */
  waitForChatReady(chatId: string): Promise<void>;
  /** Shuts the server down (retiring live chats and agents), disposes it, then removes a private root. */
  dispose(): Promise<void>;
};

export async function startIsolatedStandalone(options: IsolatedStandaloneOptions): Promise<IsolatedServer> {
  const { prepare, config: configOption, tmpPrefix = "acp-server-", root: suppliedRoot, ...rest } = options;
  const owned = suppliedRoot === undefined;
  const root = suppliedRoot ?? await mkdtemp(join(tmpdir(), tmpPrefix));
  const stateDir = join(root, "state");
  const paths: IsolatedPaths = {
    root,
    stateDir,
    projectDir: (prefix?: string) => projectDirIn(root, prefix),
  };
  let runtime: StandaloneRuntime;
  try {
    await mkdir(stateDir, { recursive: true });
    await prepare?.(paths);
    const chosen = typeof configOption === "function" ? await configOption(paths) : configOption;
    // The default file is the developer's own, which a test must not touch.
    const config: ServerOptions["config"] = chosen === undefined || chosen.kind === "default" ? { kind: "path", path: join(root, "agents.json") } : chosen;
    runtime = await startStandalone({ ...rest, config, stateDir });
  } catch (error) {
    if (owned) await rm(root, { recursive: true, force: true });
    throw error;
  }
  const started = runtime;
  const chats = (): ChatRegistryEntry[] =>
    started.server.projects.all().flatMap(project => project.application()?.registry.all() ?? []);
  return {
    ...started,
    root,
    stateDir,
    projectDir: paths.projectDir,
    chats,
    waitForChatReady: (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId),
    dispose: disposable(async () => {
      try {
        await started.server.shutdown().catch(() => {});
        await started.dispose();
      } finally {
        if (owned) await rm(root, { recursive: true, force: true });
      }
    }),
  };
}

/** Run `body` against an isolated server and always dispose it afterwards. */
export async function withIsolatedStandalone<T>(
  options: IsolatedStandaloneOptions,
  body: (runtime: IsolatedServer) => Promise<T> | T,
): Promise<T> {
  const runtime = await startIsolatedStandalone(options);
  try {
    return await body(runtime);
  } finally {
    await runtime.dispose();
  }
}

export type IsolatedClientOptions = Omit<IsolatedStandaloneOptions, "prepare"> & {
  /** Runs inside the private root before the server starts; receives the fixture marker path. */
  prepare?(paths: IsolatedPaths, markerPath: string): Promise<void> | void;
  /** Agent definitions written to `<root>/agents.json`. */
  agents?(paths: IsolatedPaths, markerPath: string): Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Marker log: a fixed path, a function of the private paths, or null to disable. Default `<root>/smoke-marker.log`. */
  markerPath?: string | ((paths: IsolatedPaths) => string) | null;
  /** Select this project directory after the session boot; `true` mints a fresh `project-*`. */
  projectDir?: string | true;
};

export type IsolatedClient = {
  runtime: IsolatedServer;
  origin: string;
  cookie: string;
  /** The first selected project, when one was selected. */
  project: SelectedProject | undefined;
  projectId: string | undefined;
  connect(options?: ConnectOptions): Promise<WsClient>;
  /** Select a directory (or mint a fresh one); the first selection becomes `project`. */
  selectProject(directory?: string): Promise<SelectedProject>;
  dispose(): Promise<void>;
};

async function bootIsolatedSession(options: IsolatedClientOptions): Promise<{ client: IsolatedClient; markerPath: string }> {
  const { prepare, agents, markerPath: markerOption, projectDir, ...standalone } = options;
  let markerPath = "";
  const runtime = await startIsolatedStandalone({
    ...standalone,
    prepare: async paths => {
      markerPath = markerOption === null
        ? ""
        : typeof markerOption === "function"
          ? markerOption(paths)
          : markerOption ?? join(paths.root, "smoke-marker.log");
      await prepare?.(paths, markerPath);
      if (agents !== undefined) {
        await writeFile(join(paths.root, "agents.json"), JSON.stringify(await agents(paths, markerPath)));
      }
    },
  });
  try {
    const url = new URL(runtime.url);
    const origin = url.origin;
    const cookie = await loginCookie(origin, url.href);
    let selected: SelectedProject | undefined;
    const selectProjectIn = async (directory?: string): Promise<SelectedProject> => {
      const result = directory === undefined
        ? await selectFreshProject(origin, cookie, runtime.root)
        : await selectProject(origin, cookie, directory);
      if (selected === undefined) selected = result;
      return result;
    };
    if (projectDir === true) await selectProjectIn();
    else if (typeof projectDir === "string") await selectProjectIn(projectDir);
    const client: IsolatedClient = {
      runtime,
      origin,
      cookie,
      get project() { return selected; },
      get projectId() { return selected?.projectId; },
      connect: (connectOptions) => connectClient(origin, cookie, connectOptions),
      selectProject: selectProjectIn,
      dispose: runtime.dispose,
    };
    return { client, markerPath };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

/** The session-boot primitive: private server + redeemed cookie + optional
 *  project selection, with the failure path disposing the server. */
export async function startIsolatedClient(options: IsolatedClientOptions): Promise<IsolatedClient> {
  return (await bootIsolatedSession(options)).client;
}

export type StandaloneFixtureOptions = Omit<IsolatedClientOptions, "projectDir"> & {
  /** Select one fresh project at boot (default true). */
  selectProject?: boolean;
  /** Default waitForMarker timeout in ms. */
  markerTimeoutMs?: number;
};

export type StandaloneFixture = IsolatedClient & {
  /** The fresh project the fixture selected at boot. */
  project: SelectedProject;
  projectId: string;
  markerPath: string;
  markerLines(): Promise<string[]>;
  waitForMarker(predicate: (lines: string[]) => boolean, label: string, timeoutMs?: number): Promise<void>;
  chats(): ChatRegistryEntry[];
  waitForChatReady(chatId: string): Promise<void>;
};

/** A real isolated server with one selected project, a marker reader/wait and
 *  chat-ready wait — the fixture the real-server suites used to copy. */
export async function startStandaloneFixture(options: StandaloneFixtureOptions): Promise<StandaloneFixture> {
  const { markerTimeoutMs, selectProject: selectAtBoot = true, ...clientOptions } = options;
  const { client, markerPath } = await bootIsolatedSession({ ...clientOptions, ...(selectAtBoot ? { projectDir: true } : {}) });
  const markerLines = createMarkerReader(markerPath);
  const waitForMarker = createWaitForMarker(markerLines, markerTimeoutMs);
  const project = (): SelectedProject => {
    const selected = client.project;
    if (selected === undefined) throw new Error("standalone fixture selected no project");
    return selected;
  };
  return {
    runtime: client.runtime,
    origin: client.origin,
    cookie: client.cookie,
    get project() { return project(); },
    get projectId() { return project().projectId; },
    markerPath,
    markerLines,
    waitForMarker,
    chats: () => client.runtime.chats(),
    waitForChatReady: chatId => client.runtime.waitForChatReady(chatId),
    connect: client.connect,
    selectProject: client.selectProject,
    dispose: client.dispose,
  };
}
