// 40-09-01: authorized project selection + catalog inspection, zero spawning.
import { expect } from "@playwright/test";
import { mkdtemp, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { startServer, startServerWith, test } from "./support/serverHarness";
import { openProject } from "./support/openChat";

async function demoAgentServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-config-"));
  const config = join(configDir, "agents.json");
  await writeFile(config, JSON.stringify({
    "demo-agent": { command: "demo-agent", args: ["--acp"] },
  }));
  return startServerWith({ env: { SCHALTPULT_CONFIG: config } });
}

test("selecting a valid absolute directory shows canonical path and agent definitions without spawning", async ({ page }) => {
  const server = await demoAgentServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    const app = page.locator("#app");
    await expect(app).toHaveAttribute("data-state", "authorized");
    // 40-WR-07: the delivered document has an applied stylesheet — consent,
    // permission and chat surfaces render as designed, not as UA controls.
    expect(await page.evaluate(() => document.styleSheets.length)).toBeGreaterThan(0);
    await openProject(page, server.url, join(dir, ".", "sub", ".."));
    await expect(page.locator("#canonical-dir")).toHaveText(await realpath(dir));
    const projectId = await app.getAttribute("data-project");
    expect(projectId).toMatch(/^[A-Za-z0-9_-]+$/);
    await expect(page.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(1);
    // selection is not launch: no agent, chat or session surface appears
    await expect(page.locator("[data-agent], [data-chat], [data-session]")).toHaveCount(0);
    // the launcher's explicit Start is the consent-gated replacement for #launch
    await expect(page.locator("#launcher-start")).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("relative, missing and file paths visibly refuse and leave the selection unchanged", async ({ page }) => {
  const server = await startServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  const file = join(dir, "not-a-directory.txt");
  await writeFile(file, "x");
  try {
    await page.goto(server.url);
    const app = page.locator("#app");
    await openProject(page, server.url, dir);
    const canonical = await page.locator("#canonical-dir").textContent();
    const projectId = await app.getAttribute("data-project");
    // R2-7 (F7): the successful open closed the drawer; reopen it for the
    // refusal cases that drive the form.
    await page.locator("#projects-toggle").click();
    for (const bad of ["relative/path", join(dir, "does-not-exist"), file]) {
      await page.locator("#directory").fill(bad);
      await page.locator("#select-project").click();
      const message = page.locator("#project-message");
      await expect(message).toHaveAttribute("data-result", "refused");
      await expect(message).not.toBeEmpty();
      await expect(page.locator("#canonical-dir")).toHaveText(canonical!);
      await expect(app).toHaveAttribute("data-project", projectId!);
    }
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("selecting a canonical alias deduplicates to the same project identity", async ({ page }) => {
  const server = await startServer();
  const dir = await mkdtemp(join(tmpdir(), "acp-project-"));
  try {
    await page.goto(server.url);
    const app = page.locator("#app");
    await openProject(page, server.url, join(dir, "inner", ".."));
    await expect(page.locator("#project-message")).toHaveAttribute("data-existed", "false");
    const first = await app.getAttribute("data-project");
    await page.locator("#projects-toggle").click();
    await page.locator("#directory").fill(await realpath(dir));
    await page.locator("#select-project").click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await expect(page.locator("#project-message")).toHaveAttribute("data-existed", "true");
    await expect(app).toHaveAttribute("data-project", first!);
  } finally { await server.dispose(); }
});

test("the project endpoint family refuses unauthenticated and wrong-origin requests", async () => {
  const server = await startServer();
  const url = new URL(server.url);
  try {
    const status = (path: string, headers: Record<string, string>, method: "POST" | "GET" = "GET", body?: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request(`${url.origin}${path}`, { method, headers }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
        req.on("error", reject);
        if (body !== undefined) req.end(body);
        else req.end();
      });
    expect(await status("/api/projects/select", { host: url.host, origin: url.origin, "content-type": "application/json" }, "POST", JSON.stringify({ directory: tmpdir() }))).toBe(401);
    expect(await status("/api/projects/abc123/catalog", { host: url.host })).toBe(401);
    expect(await status("/api/projects/select", { host: `evil.example:${url.port}` }, "POST")).toBe(403);
    expect(await status("/api/projects/unknown-endpoint", { host: url.host })).toBe(404);
  } finally { await server.dispose(); }
});

test("configured agent definitions from a valid config file appear in the catalog", async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), "acp-config-"));
  const project = await mkdtemp(join(tmpdir(), "acp-project-"));
  const config = join(dir, "agents.json");
  await writeFile(config, JSON.stringify({ "custom-agent": { command: "/usr/bin/agent", args: ["--flag", "value with spaces"] } }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: config } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await openProject(page, server.url, project);
    await expect(page.locator("#launcher-agent option")).toHaveCount(1);
    await expect(page.locator("#launcher-agent option[value='custom-agent']")).toHaveCount(1);
    await expect(page.locator("#launcher-agent option[value='demo-agent']")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});
