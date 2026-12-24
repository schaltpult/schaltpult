// Starts the real standalone server on a private state root. A test that boots
// without a stateDir resolves the developer's real state root
// (~/.local/state/schaltpult); a project select then persists there, which is
// how the pagehide beacon suite left one `acp-beacon-*` recents row per run.
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone, type ServerOptions } from "../../src/server/server.js";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { waitForChatReady as waitForChatReadyIn } from "./serverWaits.js";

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
};

export type IsolatedServer = Omit<StandaloneRuntime, "dispose"> & {
  root: string;
  stateDir: string;
  /** Waits until `chatId`'s aggregate reports lifecycle phase `ready`. */
  waitForChatReady(chatId: string): Promise<void>;
  /** Shuts the server down (retiring live chats and agents), disposes it, then removes the private root. */
  dispose(): Promise<void>;
};

export async function startIsolatedStandalone(options: IsolatedStandaloneOptions): Promise<IsolatedServer> {
  const { prepare, config: configOption, tmpPrefix = "acp-server-", ...rest } = options;
  const root = await mkdtemp(join(tmpdir(), tmpPrefix));
  const stateDir = join(root, "state");
  const paths: IsolatedPaths = {
    root,
    stateDir,
    projectDir: async (prefix = "project-") => realpath(await mkdtemp(join(root, prefix))),
  };
  let runtime: StandaloneRuntime;
  try {
    await mkdir(stateDir);
    await prepare?.(paths);
    const chosen = typeof configOption === "function" ? await configOption(paths) : configOption;
    // The default file is the developer's own, which a test must not touch.
    const config: ServerOptions["config"] = chosen === undefined || chosen.kind === "default" ? { kind: "path", path: join(root, "agents.json") } : chosen;
    runtime = await startStandalone({ ...rest, config, stateDir });
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  const started = runtime;
  const chats = (): ChatRegistryEntry[] =>
    started.server.projects.all().flatMap(project => project.application()?.registry.all() ?? []);
  return {
    ...started,
    root,
    stateDir,
    waitForChatReady: (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId),
    dispose: async () => {
      try {
        await started.server.shutdown().catch(() => {});
        await started.dispose();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}
