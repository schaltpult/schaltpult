// Shared management-surface fixture and page steps for the configuration specs:
// one real server over a temp config/state root, one real Chromium project, and
// temp-dir cleanup that always runs through dispose or the server reaper.
import { expect, type Page } from "@playwright/test";
import { realpath, rm } from "node:fs/promises";
import { agentServer, type AgentServerOptions } from "./agentServer";
import { tempDir } from "./serverHarness";
import { openProject } from "./openChat";
import { openHeaderDrawer } from "./headerMenu";

/** The default global catalog the management specs edit. */
export const DEFAULT_MANAGEMENT_AGENTS: Record<string, unknown> = {
  globalagent: { command: "/bin/global", args: ["--g"], env: { GLOBAL_KEY: "old" } },
  "demo-agent": { command: "demo-agent", args: ["--acp"] },
};

export function row(page: Page, name: string) {
  return page.locator(`#configuration-agent-definitions li.configuration-row[data-agent-definition="${name}"]`);
}

export async function selectProject(page: Page, dir: string): Promise<string> {
  if (await page.locator("#shell-drawer").isVisible()) await page.locator("#shell-drawer-close").click();
  await openProject(page, page.url(), dir);
  return (await page.locator("#app").getAttribute("data-project"))!;
}

export async function openPanel(page: Page): Promise<void> {
  const drawer = page.locator("#shell-drawer");
  if (await drawer.isHidden() || (await drawer.getAttribute("aria-label")) !== "Agent definitions") {
    await openHeaderDrawer(page, "Agent definitions");
  }
  await expect(page.locator("#configuration-panel")).toBeVisible();
}

export async function openEditor(page: Page, name: string): Promise<void> {
  await row(page, name).locator("[data-role='configuration-edit']").click();
  await expect(page.locator("#configuration-form")).toBeVisible();
  await expect(page.locator("#configuration-name")).toHaveValue(name);
}

export async function saved(page: Page): Promise<void> {
  await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "saved");
}

/** Create a tracked temp project directory. */
export async function newProjectDir(prefix = "acp-project-"): Promise<string> {
  return realpath(await tempDir(prefix));
}

export type ManagementOptions = {
  /** Server options; omitted uses the default management catalog. */
  server?: AgentServerOptions;
  /** Existing project dir; false keeps the welcome surface (no project selected). */
  project?: false | string;
  /** Open the Agent definitions panel after selecting (default true). */
  panel?: boolean;
  /** Navigate and require the authorized shell (default true). */
  navigate?: boolean;
};

export type Management = {
  ctx: Awaited<ReturnType<typeof agentServer>>;
  server: Awaited<ReturnType<typeof agentServer>>["server"];
  configPath: string;
  configDir: string;
  stateDir: string;
  project: string;
  /** The project directory selected in the page. */
  dir: string;
  /** The selected project's identity, or null on the welcome surface. */
  projectId: string | null;
  /** Marker reader when the server options define a marker. */
  markerLines?: () => Promise<string[]>;
  /** Stop the server and remove the server's and selected project's temp dirs. */
  dispose(): Promise<void>;
};

/**
 * Start a real server with the management catalog, navigate, select a fresh
 * project and open the management panel. Setup failure disposes everything.
 */
export async function openManagement(page: Page, options: ManagementOptions = {}): Promise<Management> {
  const dir = typeof options.project === "string" ? options.project : await newProjectDir();
  const ctx = await agentServer({
    configPrefix: "acp-config-",
    ...(options.server ?? { rawAgents: DEFAULT_MANAGEMENT_AGENTS }),
    project: dir,
  });
  const dispose = async (): Promise<void> => {
    await ctx.dispose();
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  };
  let projectId: string | null = null;
  try {
    if (options.navigate !== false) {
      await page.goto(ctx.server.url);
      await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    }
    if (options.project !== false) projectId = await selectProject(page, dir);
    if (options.panel !== false) await openPanel(page);
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    ctx,
    server: ctx.server,
    configPath: ctx.configPath,
    configDir: ctx.configDir,
    stateDir: ctx.server.stateDir,
    project: ctx.project,
    dir,
    projectId,
    ...(typeof (ctx as unknown as { markerLines?: () => Promise<string[]> }).markerLines === "function"
      ? { markerLines: (ctx as unknown as { markerLines: () => Promise<string[]> }).markerLines }
      : {}),
    dispose,
  };
}
