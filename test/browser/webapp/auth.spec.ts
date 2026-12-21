import { expect } from "@playwright/test";
import { request } from "node:http";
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
