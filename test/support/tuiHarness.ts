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
import { launchViaConsent, openHostSession } from "./standaloneApi.js";
import { createVirtualTerminal, KEYS, type VirtualTerminal } from "./virtualTerminal.js";
import type { WsClient } from "./wsClient.js";
import { disposable } from "./dispose.js";
import { delay } from "./ticks.js";
import { GUARD_MS } from "../../src/tui/views/promptPanel.js";

const ECHO_AGENT = join(process.cwd(), "dist-test/test/support/echoAgent.js");
const SMOKE_AGENT = join(process.cwd(), "dist-test/test/support/installedSmokeAgent.js");
const V2_AGENT = join(process.cwd(), "dist-test/test/support/v2Agent.js");
const HISTORY_AGENT = join(process.cwd(), "dist-test/test/support/historyAgent.js");

/** The exact UI copy the terminal suites act on; keep one definition. */
export const CONNECTED = "Connected";
export const READY = "Ready |";
export const ALLOW_AND_START = "Allow and start";
export const MENU_FILTER = "Letters: filter";
/** The prompt panel guard plus a scheduling margin: waits past `GUARD_MS`. */
export const PAST_GUARD_MS = GUARD_MS + 50;

/** The agent entries `startTuiServer` writes into agents.json. */
export const ECHO_AGENT_DEF = {
  command: process.execPath,
  args: [ECHO_AGENT],
  displayName: "Echo",
  protocol: "v2",
  env: { ECHO_AGENT_DELAY_MS: "5" },
};
export const HISTORY_AGENT_DEF = {
  command: process.execPath,
  args: [HISTORY_AGENT],
  displayName: "History",
  env: { HISTORY_SESSIONS: "2" },
};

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
        echo: ECHO_AGENT_DEF,
        scripted: { command: process.execPath, args: [V2_AGENT, "--flag=two words"], displayName: "Scripted", protocol: "v2", env: { ACP_V2_AGENT_CHILD: "1", ...agentEnv } },
        smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke", env: agentEnv },
        ...moreAgents,
      }));
    },
  });
  try {
    const host = await openHostSession(runtime);
    const projectId = (await host.selectProject(projectDir)).projectId;
    const browser = await host.connect();
    sockets.clear(); // what comes now is not the browser
    const send = (chatId: string, text: string): void => browser.send({ command: "chat/send", projectId, chatId, text });
    return {
      runtime, origin: host.origin, cookie: host.cookie, projectDir, projectId, browser, send,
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
      dispose: disposable(async () => {
        unsubscribe("net.server.socket", track);
        browser.ws.terminate();
        await runtime.dispose();
      }),
    };
  } catch (error) {
    unsubscribe("net.server.socket", track);
    await runtime.dispose();
    throw error;
  }
}

const tornDown = new WeakSet<object>();

/** Quit the terminal and dispose the server even when `quit()` rejects, and
 *  never throw from teardown (a teardown error must not mask the test's). */
export async function disposeTui(
  server: TuiServer | undefined,
  tui: RunningTui | undefined,
): Promise<void> {
  if (tui !== undefined && !tornDown.has(tui)) {
    tornDown.add(tui);
    try {
      await tui.quit();
    } catch {
      /* keep tearing down */
    }
  }
  if (server !== undefined && !tornDown.has(server)) {
    tornDown.add(server);
    try {
      await server.dispose();
    } catch {
      /* teardown must not mask a failure */
    }
  }
}

/** Start the replacement server first and dispose the old one only after it
 *  succeeded, so a failed restart never leaves the suite with no server to
 *  clean up. A failed old-server disposal is swallowed. */
export async function replaceTuiServer(
  previous: TuiServer | undefined,
  start: () => Promise<TuiServer>,
): Promise<TuiServer> {
  const next = await start();
  if (previous !== undefined && !tornDown.has(previous)) {
    tornDown.add(previous);
    try {
      await previous.dispose();
    } catch {
      /* the new server is the one that matters now */
    }
  }
  return next;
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

/** Wait the consent picker's guard before answering it. */
export const pastGuard = (): Promise<void> => delay(PAST_GUARD_MS);

/** Join the server's own computer and wait for the terminal to connect. */
export async function openTui(
  server: TuiServer,
  options: Parameters<typeof joinTui>[1] = {},
): Promise<RunningTui> {
  const tui = joinTui(server, options);
  await tui.terminal.waitForText(CONNECTED);
  return tui;
}

export type TuiAgentName = "Echo" | "Scripted" | "Smoke";

export type StartChatOptions = {
  /** How to answer the consent screen; "none" for an agent already consented. */
  consent?: "press" | "click" | "none";
  /** How to drive the picker; defaults to the consent style. */
  picker?: "keys" | "click";
};

const AGENT_ORDER: readonly TuiAgentName[] = ["Echo", "Scripted", "Smoke"];

/** Start a chat through the F4 picker and consent screen, then wait for Ready. */
export async function startChatFromMenu(
  terminal: VirtualTerminal,
  agent: TuiAgentName,
  options: StartChatOptions = {},
): Promise<void> {
  const consent = options.consent ?? "press";
  const picker = options.picker ?? (consent === "click" ? "click" : "keys");
  if (picker === "click") {
    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Echo/);
    await terminal.click(agent);
  } else {
    terminal.press(KEYS.f4);
    await terminal.waitForText(/Start a new chat with[\s\S]*Echo/);
    for (let i = AGENT_ORDER.indexOf(agent); i > 0; i -= 1) terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
  }
  if (consent !== "none") {
    await terminal.waitForText(ALLOW_AND_START);
    await pastGuard();
    if (consent === "click") await terminal.click(ALLOW_AND_START);
    else terminal.press(KEYS.enter);
  }
  await terminal.waitForText(READY);
}

/** Type a message into the composer and send it. */
export function typeAndSend(terminal: VirtualTerminal, text: string): void {
  terminal.type(text);
  terminal.press(KEYS.enter);
}

/** Open the F5 menu by click and follow `path` through menu entries/panels. */
export async function openTuiMenu(terminal: VirtualTerminal, ...path: string[]): Promise<void> {
  await terminal.click("F5 menu");
  for (const entry of path) {
    await terminal.waitForText(entry);
    await terminal.click(entry);
  }
}

/** The title of the framed prompt inside the open overlay, if any. */
export function promptTitle(screen: string): string | undefined {
  for (const line of screen.split("\n")) {
    const flat = line.trim();
    const framed = /┌ (.*?) ─+┐/.exec(flat);
    if (framed !== null) return framed[1]!;
    const plain = /── (.*?) \((?:Up\/Down, Enter|[0-9]+(?:-[0-9]+)? or |Enter:|Tab: answer|d:|c:)/.exec(flat);
    if (plain !== null) return plain[1]!;
  }
  return undefined;
}

/** Open the F5 menu, type a filter, and choose the first match. */
export async function filterMenu(terminal: VirtualTerminal, filter: string): Promise<void> {
  terminal.press(KEYS.f5);
  await terminal.waitForText(MENU_FILTER);
  terminal.type(filter);
  await terminal.waitForText(`Filter: ${filter}`);
  terminal.press(KEYS.enter);
}
