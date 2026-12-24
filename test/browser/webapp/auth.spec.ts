import { expect } from "@playwright/test";
import { request } from "node:http";
import { join } from "node:path";
import { webAppPath } from "../../../src/wire/sessionLink";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { startServer, test } from "./support/serverHarness";

test("bootstrap tracer: real cookie and authorized socket", async ({ page, context }) => {
  const server = await startServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => { document.addEventListener("securitypolicyviolation", () => { (window as unknown as { csp: number }).csp = 1; }); });
  try {
    const redemption = page.waitForResponse(response => response.url().endsWith("/api/session") && response.request().method() === "POST");
    await page.goto(server.url);
    expect((await redemption).status()).toBe(200);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await page.evaluate(() => location.hash)).toBe("");
    const cookies = await context.cookies();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatchObject({ name: "schaltpult_session", domain: "127.0.0.1", path: "/", httpOnly: true, sameSite: "Strict" });
    expect(await page.evaluate(async () => (await fetch("/api/session")).status)).toBe(200);
    expect(await page.evaluate(() => (window as unknown as { csp?: number }).csp)).toBeUndefined();
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
});

test("session survives refresh and new tabs, then logout revokes access", async ({ page, context }) => {
  const server = await startServer();
  const errors: string[] = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const tab = await context.newPage();
    await tab.goto(new URL(server.url).origin);
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    const reuse = await tab.evaluate(async token => (await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) })).status, new URL(server.url).hash.slice(1));
    expect(reuse).toBe(401);
    expect(await tab.evaluate(async () => (await fetch("/api/logout", { method: "POST" })).status)).toBe(200);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    expect(await tab.evaluate(async () => (await fetch("/api/session")).status)).toBe(401);
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
  expect(() => process.kill(server.pid, 0)).toThrow();
});

test("failed fixture setup immediately terminates the owned server", async () => {
  let pid = 0;
  await expect(startServer(true, value => { pid = value; })).rejects.toThrow("injected setup failure");
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow();
});

test("public assets omit bootstrap secrets and hostile inline scripts are blocked", async ({ page }) => {
  const server = await startServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const url = new URL(server.url);
    const html = await (await fetch(url.origin)).text();
    const script = await (await fetch(`${url.origin}/main.js`)).text();
    expect(html).not.toContain(url.hash.slice(1));
    expect(script).not.toContain(url.hash.slice(1));
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${url.origin}/api/session`, { headers: { host: `evil.example:${url.port}` } }, res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
      req.on("error", reject); req.end();
    });
    expect(status).toBe(403);
    await page.goto(server.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.evaluate(() => { const script = document.createElement("script"); script.textContent = "window.hostileExecuted = true"; document.body.append(script); });
    expect(await page.evaluate(() => (window as unknown as { hostileExecuted?: boolean }).hostileExecuted)).toBeUndefined();
    expect(errors).toEqual([]);
  } finally { await server.dispose(); }
  expect(() => process.kill(server.pid, 0)).toThrow();
});

test("a server restart rejects the previous runtime session", async ({ page }) => {
  const first = await startServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(first.url);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  } finally { await first.dispose(); }
  const second = await startServer();
  try {
    await page.goto(new URL(second.url).origin);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    expect(errors).toEqual([]);
  } finally { await second.dispose(); }
  expect(() => process.kill(first.pid, 0)).toThrow();
  expect(() => process.kill(second.pid, 0)).toThrow();
});

test("the terminal's link signs a new browser in and shows the named chat", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const ctx = await agentServer({
    configPrefix: "acp-link-config-", projectPrefix: "acp-link-project-", cleanup: true,
    agents: [{
      key: "v2", displayName: "V2 Agent", protocol: "v2",
      args: ["--no-warnings", join(process.cwd(), "test/support/v2Agent.ts")], env: { ACP_V2_AGENT_CHILD: "1" },
    }],
  });
  const other = await browser.newContext();
  try {
    await openChat(page, ctx.server.url, ctx.project, "v2");
    const chatId = (await page.locator("#running-region .card.selected").getAttribute("data-chat-id"))!;
    const { token, projectId } = await page.evaluate(async () => {
      const link = await (await fetch("/api/session/link", { method: "POST" })).json() as { token: string };
      const list = await (await fetch("/api/projects")).json() as { projects: { id: string }[] };
      return { token: link.token, projectId: list.projects[0]!.id };
    });
    const { origin } = new URL(ctx.server.url);
    const second = await other.newPage();
    await second.goto(`${origin}${webAppPath(projectId, chatId)}#${token}`);
    await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(second.locator("#running-region .card.selected")).toHaveAttribute("data-chat-id", chatId);
    // Without a chat the link opens the project, with its chats, and asks nothing.
    const again = await page.evaluate(async () => (await (await fetch("/api/session/link", { method: "POST" })).json() as { token: string }).token);
    const third = await (await browser.newContext()).newPage();
    try {
      await third.goto(`${origin}${webAppPath(projectId)}#${again}`);
      await expect(third.locator("#app")).toHaveAttribute("data-project", projectId);
      await expect(third.locator("#running-region .card")).toHaveAttribute("data-chat-id", chatId);
      expect(third.url()).toBe(`${origin}/`);
    } finally { await third.context().close(); }
    expect(second.url(), "neither the token nor the chat stays in the address").toBe(`${origin}/`);
  } finally {
    await other.close();
    await ctx.dispose();
  }
});
