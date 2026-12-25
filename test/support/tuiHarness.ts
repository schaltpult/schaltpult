// The terminal client against a real standalone server, with a second client
// (the "browser") that starts chats and prompts of its own.

import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";
import { createApp, type AppOptions } from "../../src/tui/app.js";
import { createTheme } from "../../src/tui/theme.js";
import type { Target } from "../../src/tui/options.js";
import type { AuthCredential } from "../../src/server/authFile.js";
import { readLocalServer } from "../../src/util/localServer.js";
import { startIsolatedStandalone, type IsolatedServer } from "./isolatedServer.js";
import { launchViaConsent, selectProjectId } from "./standaloneApi.js";
import { createVirtualTerminal, type VirtualTerminal } from "./virtualTerminal.js";
import { connectClient, type WsClient } from "./wsClient.js";

const ECHO_AGENT = join(process.cwd(), "dist-test/test/support/echoAgent.js");
const SMOKE_AGENT = join(process.cwd(), "dist-test/test/support/installedSmokeAgent.js");
const V2_AGENT = join(process.cwd(), "dist-test/test/support/v2Agent.js");

export type TuiServer = {
  runtime: IsolatedServer;
  origin: string;
  /** The browser's session. */
  cookie: string;
  projectDir: string;
  projectId: string;
  browser: WsClient;
  /** Start a chat as the browser and send it `prompt`; answers its chat id. */
  startChat(prompt: string): Promise<string>;
  send(chatId: string, text: string): void;
  /** Cut every connection except the browser's, as a network loss would. */
  dropConnections(): void;
  dispose(): Promise<void>;
};

export async function startTuiServer(credential?: AuthCredential, agentEnv: Record<string, string> = {}, moreAgents: Record<string, unknown> = {}): Promise<TuiServer> {
  let projectDir = "";
  const sockets = new Set<Socket>();
  const track = (message: unknown): void => { sockets.add((message as { socket: Socket }).socket); };
  subscribe("net.server.socket", track);
  const runtime = await startIsolatedStandalone({
    port: 0,
    announceLocal: true,
    ...(credential === undefined ? {} : { credential }),
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: make }) => {
      projectDir = await make();
      await writeFile(join(root, "agents.json"), JSON.stringify({
        echo: { command: process.execPath, args: [ECHO_AGENT], displayName: "Echo", protocol: "v2", env: { ECHO_AGENT_DELAY_MS: "5" } },
        scripted: { command: process.execPath, args: [V2_AGENT, "--flag=two words"], displayName: "Scripted", protocol: "v2", env: { ACP_V2_AGENT_CHILD: "1", ...agentEnv } },
        smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke", env: agentEnv },
        ...moreAgents,
      }));
    },
  });
  try {
    const url = new URL(runtime.url);
    const session = await fetch(`${url.origin}/api/session`, {
      method: "POST", headers: { origin: url.origin, "content-type": "application/json" }, body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
    const projectId = await selectProjectId(url.origin, cookie, projectDir);
    const browser = await connectClient(url.origin, cookie);
    sockets.clear(); // what comes now is not the browser
    const send = (chatId: string, text: string): void => browser.send({ command: "chat/send", projectId, chatId, text });
    return {
      runtime, origin: url.origin, cookie, projectDir, projectId, browser, send,
      async startChat(prompt) {
        const { chatId } = await launchViaConsent(browser, projectId, "echo", { fromPresentedChat: true });
        await runtime.waitForChatReady(chatId);
        send(chatId, prompt);
        return chatId;
      },
      dropConnections: () => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
      },
      async dispose() {
        unsubscribe("net.server.socket", track);
        browser.ws.terminate();
        await runtime.dispose();
      },
    };
  } catch (error) {
    unsubscribe("net.server.socket", track);
    await runtime.dispose();
    throw error;
  }
}

/** A client on the server's own computer, which needs no sign-in. */
export function joinTui(server: TuiServer, options: Parameters<typeof startTui>[1] = {}): RunningTui {
  return startTui({ kind: "own", serverArgs: [] }, { project: server.projectDir, findServer: () => readLocalServer(server.runtime.stateDir), ...options });
}

export type RunningTui = { terminal: VirtualTerminal; quit(): Promise<void>; ended(): string | null | undefined };

/** `ended()` is undefined while it runs, null after a requested quit. */
export function startTui(target: Target, options: Partial<AppOptions> & { columns?: number; rows?: number; fixedColors?: boolean } = {}): RunningTui {
  const { columns, rows, fixedColors, ...rest } = options;
  const terminal = createVirtualTerminal(columns, rows, fixedColors);
  let ended: string | null | undefined;
  const app = createApp({
    terminal, theme: createTheme({}), target, cwd: process.cwd(),
    findServer: async () => undefined,
    lockStart: () => () => {},
    startServer: () => Promise.reject(new Error("no server in this test")),
    ended: problem => { ended = problem ?? null; },
    ...rest,
  });
  app.start();
  return { terminal, quit: () => app.quit(), ended: () => ended };
}
