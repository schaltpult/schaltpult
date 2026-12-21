// 57-10: the real built server with the history agent definition. Every browser
// history spec starts one of these over its own state root; no route, socket,
// server or agent stub is involved. The marker file is the agent's own record
// (pids, requests), so pid hygiene is observed rather than assumed.
import { expect, type Page } from "@playwright/test";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentFrames, type WireFrame } from "./frames";
import { openChat, openProject } from "./openChat";
import { startServerWith } from "./serverHarness";
import { waitForMarkerCount } from "./markers";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");

export type HistoryServerOptions = {
  /** HISTORY_* variables for the agent definition. */
  env?: Record<string, string>;
  /** Extra server-process environment (never the agent's). */
  serverEnv?: Record<string, string>;
  /** Caller-owned state root (a restart case drives two servers over one). */
  stateDir?: string;
  /** Caller-owned project directory. */
  project?: string;
  /** Caller-owned agent config directory reused across a restart so the
   * effective agent definition (including its marker env) stays identical. */
  configDir?: string;
  /** agent definition overrides (for example a different displayName). */
  agentDefinition?: Record<string, unknown>;
  /** More history-agent definitions, each with its own marker file (`<name>-marker.log`). */
  extraAgents?: Record<string, { displayName: string; env?: Record<string, string> }>;
};

export type HistoryServerContext = {
  server: Awaited<ReturnType<typeof startServerWith>>;
  project: string;
  configPath: string;
  markerPath: string;
  configDir: string;
  stateDir: string;
  markerLines(): Promise<string[]>;
  /** Marker lines of an extra agent definition. */
  extraMarkerLines(name: string): Promise<string[]>;
  /** Every `pid:<n>` the agent published, in order. */
  pids(): Promise<number[]>;
  waitForMarker(prefix: string, minCount?: number, timeoutMs?: number): Promise<void>;
  dispose(): Promise<void>;
};

/**
 * Linux-only identity check before a leftover pid is killed: the pid must
 * still be a history agent, so a recycled pid is never signalled.
 */
async function isHistoryAgentPid(pid: number): Promise<boolean> {
  try {
    const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8");
    return cmdline.includes("historyAgent.ts");
  } catch {
    return false;
  }
}

export async function startHistoryServer(options: HistoryServerOptions = {}): Promise<HistoryServerContext> {
  const configDir = options.configDir ?? await mkdtemp(join(tmpdir(), "acp-history-config-"));
  if (options.configDir !== undefined) await mkdir(configDir, { recursive: true });
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "history-marker.log");
  const ownedProject = options.project === undefined;
  const project = options.project ?? await realpath(await mkdtemp(join(tmpdir(), "acp-history-project-")));

  const agentDefinition = {
    command: process.execPath,
    args: [HISTORY_AGENT],
    displayName: "History Agent",
    env: { HISTORY_MARKER: markerPath, ...options.env },
    ...options.agentDefinition,
  };
  await rm(markerPath, { force: true });
  const agentDefinitions: Record<string, unknown> = { smoke: agentDefinition };
  for (const [name, extra] of Object.entries(options.extraAgents ?? {})) {
    const extraMarker = join(configDir, `${name}-marker.log`);
    await rm(extraMarker, { force: true });
    agentDefinitions[name] = {
      command: process.execPath,
      args: [HISTORY_AGENT],
      displayName: extra.displayName,
      env: { HISTORY_MARKER: extraMarker, ...extra.env },
    };
  }
  await writeFile(configPath, JSON.stringify(agentDefinitions));
  let server: HistoryServerContext["server"];
  try {
    server = await startServerWith({
      env: { SCHALTPULT_CONFIG: configPath, ...options.serverEnv },
      ...(options.stateDir !== undefined ? { stateDir: options.stateDir } : {}),
    });
  } catch (error) {
    await rm(configDir, { recursive: true, force: true });
    if (ownedProject) await rm(project, { recursive: true, force: true });
    throw error;
  }

  async function markerLines(): Promise<string[]> {
    try {
      return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0);
    } catch {
      return [];
    }
  }

  async function pids(): Promise<number[]> {
    return (await markerLines())
      .filter(line => /^pid:\d+$/.test(line))
      .map(line => Number(line.slice("pid:".length)));
  }

  async function extraMarkerLines(name: string): Promise<string[]> {
    try {
      return (await readFile(join(configDir, `${name}-marker.log`), "utf8")).split("\n").filter(line => line.length > 0);
    } catch {
      return [];
    }
  }

  /** Every pid any of this context's markers published (leftover-kill set). */
  async function allPublishedPids(): Promise<number[]> {
    const out: number[] = [];
    for (const file of await readdir(configDir).catch(() => [] as string[])) {
      if (!file.endsWith("marker.log")) continue;
      const text = await readFile(join(configDir, file), "utf8").catch(() => "");
      for (const line of text.split("\n")) if (/^pid:\d+$/.test(line)) out.push(Number(line.slice("pid:".length)));
    }
    return out;
  }

  const waitForMarker = (prefix: string, minCount = 1, timeoutMs = 30_000): Promise<void> => waitForMarkerCount(markerLines, prefix, minCount, timeoutMs);

  let disposed: Promise<void> | undefined;
  async function performDispose(): Promise<void> {
    const published = await allPublishedPids();
    await server.dispose();
    // Only this context's children: the pids its own marker published, and only
    // while they are still history agents.
    for (const pid of published) {
      if (!await isHistoryAgentPid(pid)) continue;
      try { process.kill(pid, "SIGKILL"); } catch { /* already retired */ }
    }
    await rm(configDir, { recursive: true, force: true });
    if (ownedProject) await rm(project, { recursive: true, force: true });
  }

  return {
    server,
    project,
    configPath,
    markerPath,
    configDir,
    stateDir: server.stateDir,
    markerLines,
    extraMarkerLines,
    pids,
    waitForMarker,
    dispose: () => (disposed ??= performDispose()),
  };
}

/** `kill(pid, 0)` answers ESRCH once the process is gone. */
export async function isRetired(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// --- page-side evidence helpers (observation only; nothing is faked) ---------

export { sentFrames, type WireFrame };

export function collectErrors(page: Page): { page: string[]; console: string[] } {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  return { page: pageErrors, console: consoleErrors };
}

/** Wire commands sent since an index (JSON envelopes only). */
export function commandsSince(frames: WireFrame[], from: number): string[] {
  return frames.slice(from)
    .map(frame => frame.command)
    .filter((command): command is string => typeof command === "string");
}

export function chatOrAuthFrames(commands: readonly string[]): string[] {
  return commands.filter(command => command.startsWith("chat/") || command.startsWith("consent/") || command.startsWith("auth/"));
}

export const agentRowNamed = (page: Page, displayName: string) => page.locator("#agents-region .agents-row.agents-agent", { hasText: displayName });
export const agentRow = (page: Page) => agentRowNamed(page, "History Agent");
export const sessionRows = (page: Page) => page.locator("#agents-region .agents-row.agents-session");
export const hintRow = (page: Page, text: string) => page.locator("#agents-region .agents-row.agents-hint", { hasText: text });
export const loadMoreRow = (page: Page) => hintRow(page, "Load more…");
export const consentRow = (page: Page) => hintRow(page, "Grant access…");
export const inlineBlock = (page: Page) => page.locator("#agents-region .agents-inline");

/** Close the Projects drawer (it overlays the rail at some widths). */
export async function closeDrawer(page: Page): Promise<void> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await expect(page.locator("#shell-drawer")).toBeHidden();
}

/** Open a project and leave the Agents region reachable. */
export async function openHistoryProject(page: Page, url: string, dir: string): Promise<void> {
  await openProject(page, url, dir);
  await closeDrawer(page);
}

export async function projectIdFromApi(page: Page): Promise<string> {
  const body = await page.evaluate(async () => {
    const response = await fetch("/api/projects");
    return response.ok ? await response.json() as { projects?: { id?: unknown }[] } : undefined;
  });
  const id = body?.projects?.find(candidate => typeof candidate.id === "string")?.id;
  if (typeof id !== "string") throw new Error("the real /api/projects response listed no project id");
  return id;
}

export type CapabilityRecord = { sessionList: boolean; loadSession: boolean; sessionResume: boolean };
export type SeedEntry = { sessionId: string; title: string; firstPrompt?: string; createdAt: number; lastActiveAt: number };

export const seedEntry = (sessionId: string, title: string, lastActiveAt: number): SeedEntry => ({
  sessionId,
  title,
  createdAt: lastActiveAt - 60_000,
  lastActiveAt,
});

/** Write the real document shapes (history.json, session-capabilities.json) into a state root. */
export async function seedDocuments(stateDir: string, projectId: string, project: string, args: {
  capabilities?: CapabilityRecord;
  entries?: SeedEntry[];
  removeConsent?: boolean;
}): Promise<void> {
  if (args.capabilities !== undefined) {
    await writeFile(join(stateDir, "session-capabilities.json"), JSON.stringify({
      version: 1,
      projects: { [projectId]: { version: 1, agents: { smoke: args.capabilities } } },
    }, null, 2));
  }
  if (args.entries !== undefined) {
    await writeFile(join(stateDir, "history.json"), JSON.stringify({
      version: 1,
      projects: {
        [projectId]: {
          version: 1,
          agents: { smoke: args.entries.map(item => ({ cwd: project, ...item })) },
        },
      },
    }, null, 2));
  }
  if (args.removeConsent === true) await rm(join(stateDir, "consent.json"), { force: true });
}

export type SeededScene = {
  ctx: HistoryServerContext;
  projectId: string;
  /** Navigate the page to the second server (install frame capture first). */
  open(page: Page): Promise<void>;
  dispose(): Promise<void>;
};

/**
 * The two-phase scene: a real server start records the chat's capability and
 * durable consent; the documents are then rewritten, consent dropped and a
 * second real server started over the same state root and project.
 */
export async function seededHistoryScene(page: Page, args: {
  capabilities?: CapabilityRecord;
  entries?: SeedEntry[];
  history?: Record<string, string>;
  agentDefinition?: Record<string, unknown>;
  extraAgents?: HistoryServerOptions["extraAgents"];
  keepConsent?: boolean;
}): Promise<SeededScene> {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-history-state-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-history-project-")));
  const configDir = await mkdtemp(join(tmpdir(), "acp-history-restart-config-"));
  let projectId: string;
  const owner = await startHistoryServer({ stateDir, project, configDir, env: args.history, agentDefinition: args.agentDefinition, extraAgents: args.extraAgents });
  try {
    await openChat(page, owner.server.url, owner.project);
    await expect.poll(() => owner.pids(), { timeout: 20_000 }).toHaveLength(1);
    projectId = await projectIdFromApi(page);
    // Leave the first server's page so its reconnect attempts never colour the
    // second server's console record.
    await page.goto("about:blank");
  } finally {
    await owner.dispose();
  }
  await seedDocuments(stateDir, projectId, project, {
    ...(args.capabilities !== undefined ? { capabilities: args.capabilities } : {}),
    ...(args.entries !== undefined ? { entries: args.entries } : {}),
    removeConsent: args.keepConsent !== true,
  });
  const ctx = await startHistoryServer({ stateDir, project, configDir, env: args.history, agentDefinition: args.agentDefinition, extraAgents: args.extraAgents });
  return {
    ctx,
    projectId,
    async open(target: Page) {
      await target.goto(ctx.server.url);
      await openHistoryProject(target, ctx.server.url, ctx.project);
    },
    async dispose() {
      await ctx.dispose();
      await rm(configDir, { recursive: true, force: true });
      await rm(stateDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}
