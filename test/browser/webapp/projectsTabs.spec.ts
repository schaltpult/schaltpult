// 41-06/41-07: one project per tab, shared runtimes, concurrent projects and
// selection feedback in real Chromium against the real server.
import { expect } from "@playwright/test";
import { readdir, realpath } from "node:fs/promises";
import { basename } from "node:path";
import { startServer, test, tempDir } from "./support/serverHarness";
import { demoAgentServer } from "./support/demoAgentServer";
import { chooseUrl, openProject } from "./support/openChat";
import { typePrompt } from "./support/composer";
import { settleWindow } from "../support/waits.js";
import { childPidsOf, launchChat, selectProject, smokeServer, spawnCount } from "./support/projectsFixture";

test("beside a live chat every other project can be opened here or in a new tab", async ({ page }) => {
  const ctx = await smokeServer();
  const one = await tempDir("acp-project-");
  const two = await tempDir("acp-project-");
  try {
    await page.goto(ctx.server.url);
    await selectProject(page, one);
    await selectProject(page, two);
    await launchChat(page);
    await page.locator("#projects-toggle").click();
    // Per-row controls are class-based, not document ids.
    const rows = page.locator("#recents li[data-project-id]");
    await expect(rows).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      const row = rows.nth(index);
      await expect(row.locator("[data-role='open-in-new-tab']")).toHaveCount(1);
      // Round 3: the new-tab action is a labelled external-link icon; the
      // tab's own project still says Current.
      await expect(row.locator("[data-role='open-in-new-tab']")).toHaveAttribute("aria-label", /^Open .+ in new tab$/);
    }
    await expect(page.locator("#recents [data-role='open-recent']")).toHaveCount(1);
    await expect(page.locator("#recents [data-role='open-recent']")).toBeEnabled();
    await expect(page.locator("#recents [data-role='recents-current']")).toHaveCount(1);
    // R2-7 (F6/F7): the saved list leads; the directory form is collapsed
    // behind its disclosure.
    const form = page.locator("#project-form");
    await expect(form).toBeHidden();
    const addToggle = page.locator("#project-form-toggle");
    await expect(addToggle).toBeVisible();
    await expect(addToggle).toHaveAttribute("aria-expanded", "false");
    await addToggle.click();
    await expect(addToggle).toHaveAttribute("aria-expanded", "true");
    await expect(form).toBeVisible();
    await expect(page.locator("#directory")).toBeEditable();
    await expect(page.locator("#select-project")).toBeEnabled();
    await expect(page.locator("#recents [id]")).toHaveCount(0);
    // The singleton shell Projects link opens the list in a new tab.
    const link = page.locator("#projects-link");
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", "/?choose");
    await expect(link).toHaveAttribute("target", "_blank");

    const target = rows.first().getAttribute("data-project-id");
    const projectId = (await target)!;
    await page.evaluate(() => {
      (window as unknown as { __opened: Array<{ url: string; target: string }> }).__opened = [];
      window.open = (url?: string | URL, name?: string) => {
        (window as unknown as { __opened: Array<{ url: string; target: string }> }).__opened.push({ url: String(url), target: name ?? "" });
        return null;
      };
    });
    await rows.first().locator("[data-role='open-in-new-tab']").click();
    const opened = await page.evaluate(() => (window as unknown as { __opened: Array<{ url: string; target: string }> }).__opened);
    expect(opened[0]?.url).toBe(`/?project=${encodeURIComponent(projectId)}`);
    expect(opened[0]?.target).toBe("_blank");
  } finally { await ctx.dispose(); }
});

test("two tabs on one project share its runtime while another project keeps its cwd", async ({ page, context }) => {
  const ctx = await smokeServer();
  const one = await realpath(await tempDir("acp-project-"));
  const two = await realpath(await tempDir("acp-project-"));
  const origin = new URL(ctx.server.url).origin;
  try {
    await page.goto(ctx.server.url);
    const firstId = await selectProject(page, one);
    await launchChat(page);
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);
    await expect(async () => expect(spawnCount(ctx.server)).toBe(1)).toPass();

    // A second tab on the SAME project preselects then reopens that one runtime.
    const sameProject = await context.newPage();
    await sameProject.goto(`${origin}/?project=${encodeURIComponent(firstId)}`);
    await sameProject.locator("#projects-toggle").click();
    await sameProject.locator(`#recents li[data-project-id="${firstId}"] [data-role='open-recent']`).click();
    await expect(sameProject.locator("#project-message")).toHaveAttribute("data-result", "selected");
    const listed = await sameProject.evaluate(async () => (await fetch("/api/projects")).json()) as { projects: Array<{ id: string; selected: boolean; liveChats: number }> };
    const shared = listed.projects.find(candidate => candidate.id === firstId);
    expect(shared?.selected).toBe(true);
    expect(shared?.liveChats).toBe(1);
    await settleWindow(sameProject, 200, "reopening one project starts no second agent");
    expect(spawnCount(ctx.server)).toBe(1);

    // A tab on another project gets its own runtime, process and cwd.
    const otherProject = await context.newPage();
    await otherProject.goto(chooseUrl(ctx.server.url));
    const secondId = await selectProject(otherProject, two);
    expect(secondId).not.toBe(firstId);
    await launchChat(otherProject);
    await expect(otherProject.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", two);
    // the first tab's chat never changes project or cwd
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);
    await expect(page.locator("#app")).toHaveAttribute("data-project", firstId);
    await expect(async () => expect(spawnCount(ctx.server)).toBe(2)).toPass();
  } finally { await ctx.dispose(); }
});

// 41-07: PROJ-03/PROJ-04 concurrency and isolation in real Chromium against
// the real server. The smoke fixture returns the SAME raw session id
// (`smoke-session`) for every spawn, so the two live sessions coincide by id;
// the evidence rests on two real-fs session-new markers and project-scoped
// transcripts, never on an unrendered shell id.
test("two projects run concurrently without crossing and shutdown retires both", async ({ page, context }) => {
  const ctx = await smokeServer();
  const one = await realpath(await tempDir("acp-project-"));
  const two = await realpath(await tempDir("acp-project-"));
  const beforeOne = await readdir(one);
  const beforeTwo = await readdir(two);
  try {
    // Tab A: save, reopen and launch its own chat.
    await page.goto(ctx.server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const firstId = await selectProject(page, one);
    await launchChat(page);
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);

    // Tab B joins the same browser context, so it inherits the session cookie
    // but owns its own project, runtime, process, consent and transcript.
    const second = await context.newPage();
    await second.goto(chooseUrl(ctx.server.url));
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    const secondId = await selectProject(second, two);
    expect(secondId).not.toBe(firstId);
    await launchChat(second);
    await expect(second.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", two);

    // Both chats are live at the same time; neither tab retargeted the other.
    await expect(page.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(page.locator("#stop-chat")).toBeVisible();
    await expect(second.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(second.locator("#stop-chat")).toBeVisible();
    await expect(page.locator("#app")).toHaveAttribute("data-project", firstId);
    await expect(second.locator("#app")).toHaveAttribute("data-project", secondId);
    await expect(page.locator("#app [data-role='banner-dir']")).toHaveAttribute("title", one);
    await expect(async () => expect(spawnCount(ctx.server)).toBe(2)).toPass();
    const hint = await second.evaluate(() => sessionStorage.getItem("schaltpult.lastChat"));
    const chatB = (JSON.parse(hint ?? "{}") as { chatId?: string }).chatId ?? "";
    expect(chatB).not.toBe("");

    // Distinct prompts prove each transcript only ever shows its own work even
    // though both ACP sessions carry the identical raw id `smoke-session`.
    await typePrompt(page, "alpha");
    await typePrompt(second, "beta");
    await expect(page.locator("#app [data-role='row-user']", { hasText: "alpha" })).toHaveCount(1);
    await expect(second.locator("#app [data-role='row-user']", { hasText: "beta" })).toHaveCount(1);
    await expect(page.locator("#app [data-role='row-user']", { hasText: "beta" })).toHaveCount(0);
    await expect(second.locator("#app [data-role='row-user']", { hasText: "alpha" })).toHaveCount(0);
    await expect(page.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await expect(second.locator("#app [data-role='row-md']", { hasText: "Smoke stream 2." })).toHaveCount(1);
    await expect(async () => {
      const lines = await ctx.markerLines();
      expect(lines.filter(line => line === "session-new")).toHaveLength(2);
      expect(lines).toContain("prompt-start:alpha");
      expect(lines).toContain("prompt-start:beta");
    }).toPass();

    // A connection bound to A refuses a fully shaped command for B's chat: no
    // B transcript change and page 1 keeps addressing its own project/chat.
    await page.evaluate(async ({ projectA, projectB, chatId }: { projectA: string; projectB: string; chatId: string }) => {
      const socket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/stream`);
      const received: Array<Record<string, unknown>> = [];
      socket.addEventListener("message", event => { received.push(JSON.parse(String(event.data)) as Record<string, unknown>); });
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(), { once: true });
        socket.addEventListener("error", () => reject(new Error("stream refused")), { once: true });
      });
      // Bind exactly like a tab's own socket does on its first command — with
      // a read-only diagnostics projection of project A.
      socket.send(JSON.stringify({ command: "diagnostics/read", projectId: projectA }));
      // Wait for the diagnostics projection (the explicit bind barrier).
      const started = Date.now();
      while (!received.some(frame => frame.t === "diagnostics" && frame.projectId === projectA)) {
        if (Date.now() - started > 10_000) throw new Error("no diagnostics projection");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      socket.send(JSON.stringify({ command: "chat/send", projectId: projectB, chatId, text: "cross-project" }));
      (window as unknown as { __crossProject?: { socket: WebSocket; received: Array<Record<string, unknown>> } }).__crossProject = { socket, received };
    }, { projectA: firstId, projectB: secondId, chatId: chatB });
    // The refusal is logged by the server; wait for that explicit fact, then
    // close the control socket and read what it received.
    await expect(async () => {
      expect(ctx.server.stderr().filter(line => /refused command \(connection bound to another project\)/.test(line)).length).toBeGreaterThan(0);
    }).toPass();
    const frames = await page.evaluate(() => {
      const state = (window as unknown as { __crossProject?: { socket: WebSocket; received: Array<Record<string, unknown>> } }).__crossProject;
      state?.socket.close();
      return state?.received ?? [];
    }) as Array<Record<string, unknown>>;
    expect(frames.some(frame => frame.t === "diagnostics" && frame.projectId === firstId)).toBe(true);
    await expect(second.locator("#app [data-role='row-user']", { hasText: "cross-project" })).toHaveCount(0);
    expect(await ctx.markerLines()).not.toContain("prompt-start:cross-project");
    await expect(page.locator("#app")).toHaveAttribute("data-project", firstId);
    await expect(second.locator("#app")).toHaveAttribute("data-project", secondId);

    // Closing page 1 drops only its lease: A's process stays owned and live.
    const agentPids = childPidsOf(ctx.server.pid);
    expect(agentPids).toHaveLength(2);
    await page.close();
    await settleWindow(second, 400, "closing one tab retires no agent process");
    expect(spawnCount(ctx.server)).toBe(2);
    expect(ctx.server.stderr().filter(line => /shutdown:|retired/.test(line))).toEqual([]);
    for (const pid of agentPids) expect(() => process.kill(pid, 0)).not.toThrow();
    await expect(second.locator("#app [data-role='timeline']")).toHaveCount(1);
    await expect(second.locator("#stop-chat")).toBeVisible();

    // Server shutdown retires every owner for both projects — truthfully
    // confirmed — and no project directory gains a file.
    process.kill(ctx.server.pid, "SIGTERM");
    await ctx.server.exited;
    const shutdownLine = ctx.server.stderr().find(line => line.startsWith("shutdown:"));
    expect(shutdownLine).toBeDefined();
    expect((JSON.parse(shutdownLine!.slice("shutdown:".length)) as { confirmed?: boolean }).confirmed).toBe(true);
    for (const pid of agentPids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    expect(await readdir(one)).toEqual(beforeOne);
    expect(await readdir(two)).toEqual(beforeTwo);
  } finally { await ctx.dispose(); }
});

// webapp-open-project-feedback: reopening a saved project must move every
// selection-owned surface at once. The header used to keep "No project
// selected" because only the directory form ran the shared welcome render.
test("reopening a recent updates the header and empty surface, not just the row", async ({ page, context }) => {
  const server = await demoAgentServer();
  const dir = await tempDir("acp-project-");
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;
    const canonical = await realpath(dir);

    // A second tab has no sessionStorage hint: with `?choose` it starts unselected.
    const tab = await context.newPage();
    await tab.goto(chooseUrl(server.url));
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(tab.locator("#shell-project-name")).toHaveText("No project selected");
    await tab.locator("#projects-toggle").click();
    const row = tab.locator(`#recents li[data-project-id="${projectId}"]`);
    await expect(row).toHaveCount(1);

    await row.locator("[data-role='open-recent']").click();
    await expect(tab.locator("#app")).toHaveAttribute("data-project", projectId);
    await expect(tab.locator("#shell-project-name")).toHaveText(basename(canonical));
    await expect(tab.locator("#shell-project-path")).toHaveText(canonical);
    await expect(tab.locator("#shell-project-path")).toBeVisible();
    await expect(tab.locator("[data-role='chat-empty']")).toHaveAttribute("data-kind", "no-selection");
    await expect(tab.locator("[data-role='chat-empty'] h3")).toHaveText("No chat selected");
  } finally { await server.dispose(); }
});

// The confirmation response is the selection authority. Catalog and recents are
// detail loads; failing them must not leave the surface claiming no project.
test("the selection surface appears even when catalog and recents detail fail", async ({ page, context }) => {
  const server = await startServer();
  const dir = await tempDir("acp-project-");
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;

    const tab = await context.newPage();
    await tab.goto(chooseUrl(server.url));
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    await tab.locator("#projects-toggle").click();
    const row = tab.locator(`#recents li[data-project-id="${projectId}"]`);
    await expect(row).toHaveCount(1);
    // Fail every detail read from here on; the open POST still succeeds.
    await tab.route("**/api/projects**", route => {
      const url = new URL(route.request().url());
      const detail = route.request().method() === "GET"
        && (url.pathname === "/api/projects" || url.pathname.endsWith("/catalog"));
      return detail ? route.abort() : route.continue();
    });

    await row.locator("[data-role='open-recent']").click();
    await expect(tab.locator("#app")).toHaveAttribute("data-project", projectId);
    await expect(tab.locator("#shell-project-name")).toHaveText(basename(dir));
  } finally { await server.dispose(); }
});

// A slow open must say so immediately instead of looking inert.
test("an open request shows progress before the server answers", async ({ page, context }) => {
  const server = await startServer();
  const dir = await tempDir("acp-project-");
  try {
    await page.goto(server.url);
    await openProject(page, server.url, dir);
    const projectId = (await page.locator("#app").getAttribute("data-project"))!;

    const tab = await context.newPage();
    await tab.goto(chooseUrl(server.url));
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    await tab.locator("#projects-toggle").click();
    const row = tab.locator(`#recents li[data-project-id="${projectId}"]`);
    await expect(row).toHaveCount(1);
    await tab.route("**/api/projects/open", async route => {
      await new Promise(resolve => setTimeout(resolve, 1_500));
      await route.continue();
    });

    const open = row.locator("[data-role='open-recent']");
    await open.click();
    await expect(tab.locator("#project-message")).toHaveAttribute("data-result", "opening");
    await expect(tab.locator("#project-message")).toHaveText("Opening project…");
    await expect(open).toBeDisabled();
    await expect(open).toHaveText("Opening…");
    await expect(tab.locator("#shell-project-name")).toHaveText(basename(dir));
  } finally { await server.dispose(); }
});

// The directory form shares the same progress contract as a saved row.
test("the directory form reports progress before the server answers", async ({ page }) => {
  const server = await startServer();
  const dir = await tempDir("acp-project-");
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.locator("#projects-toggle").click();
    await page.locator("#directory").fill(dir);
    await page.route("**/api/projects/select", async route => {
      await new Promise(resolve => setTimeout(resolve, 1_500));
      await route.continue();
    });

    const submit = page.locator("#select-project");
    await submit.click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "opening");
    await expect(page.locator("#project-message")).toHaveText("Opening project…");
    await expect(submit).toBeDisabled();
    await expect(page.locator("#shell-project-name")).not.toHaveText("No project selected");
  } finally { await server.dispose(); }
});
