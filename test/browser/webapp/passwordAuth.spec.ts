// Username/password sign-in in a real browser against the real standalone
// server. Each test owns its temp auth.json (mode 0600), a temp HOME so the
// developer's ~/.config/schaltpult/auth.json never leaks into a run, and its
// own `--port 0` server.

import { expect, type Page } from "@playwright/test";
import { randomBytes, scryptSync } from "node:crypto";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { expectNoStatus, statusLine } from "../support/messageBar";
import { openChat, openProject } from "./support/openChat";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/authSmokeAgent.ts");

const USERNAME = "alice";
const PASSWORD = "correct-horse-battery-staple";
const INVALID_COPY = "Invalid username or password.";
const RATE_LIMIT_COPY = "Too many attempts — wait a moment and try again.";

function passwordHash(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize("NFC"), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

async function createAuthFixture() {
  const root = await mkdtemp(join(tmpdir(), "schaltpult-auth-"));
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const authFile = join(root, "auth.json");
  await writeFile(authFile, `${JSON.stringify({
    version: 1,
    username: USERNAME,
    passwordHash: passwordHash(PASSWORD),
  }, null, 2)}\n`);
  await chmod(authFile, 0o600);
  return {
    root,
    home,
    authFile,
    dispose: async () => { await rm(root, { recursive: true, force: true }); },
  };
}

type AuthServer = Awaited<ReturnType<typeof startAuthServer>>;

async function startAuthServer() {
  const fixture = await createAuthFixture();
  try {
    const server = await startServerWith({
      env: { HOME: fixture.home, SCHALTPULT_AUTH_FILE: fixture.authFile },
    });
    return {
      fixture,
      server,
      origin: new URL(server.url).origin,
      dispose: async () => {
        await server.dispose();
        await fixture.dispose();
      },
    };
  } catch (error) {
    await fixture.dispose().catch(() => {});
    throw error;
  }
}

async function signIn(page: Page, username = USERNAME, password = PASSWORD): Promise<void> {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

const passwordPost = (page: Page) =>
  page.waitForResponse(response =>
    response.url().endsWith("/api/session/password") && response.request().method() === "POST");

test("bare origin shows the sign-in form: wrong credentials stay on the form, right credentials authorize", async ({ page, context }) => {
  const ctx: AuthServer = await startAuthServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await expect.poll(() => ctx.server.stderr().join("\n")).toContain("password sign-in enabled");
    await page.goto(ctx.origin);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    const login = page.locator("[data-role='login']");
    await expect(login).toBeVisible();
    const username = page.getByLabel("Username");
    const password = page.getByLabel("Password");
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await expect(username).toHaveAttribute("type", "text");
    await expect(username).toHaveAttribute("autocomplete", "username");
    await expect(password).toHaveAttribute("type", "password");
    await expect(password).toHaveAttribute("autocomplete", "current-password");
    await expect(username).toBeFocused();
    await expectNoStatus(page);

    await username.fill(USERNAME);
    await password.fill("wrong-password-123");
    const rejected = passwordPost(page);
    await submit.click();
    expect((await rejected).status()).toBe(401);
    await expect(page.locator("[data-role='login-error']")).toHaveText(INVALID_COPY);
    await expect(page.locator("[data-role='login-error']")).toBeVisible();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(login).toBeVisible();
    await expect(username).toHaveValue(USERNAME);
    await expect(password).toHaveValue("wrong-password-123");

    await password.fill(PASSWORD);
    const accepted = passwordPost(page);
    await submit.click();
    expect((await accepted).status()).toBe(200);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(login).toBeHidden();
    expect(await page.evaluate(() => location.hash)).toBe("");
    const cookies = await context.cookies();
    const session = cookies.find(cookie => cookie.name === "schaltpult_session");
    expect(session).toMatchObject({ httpOnly: true, sameSite: "Strict", path: "/" });
    expect(await page.evaluate(async () => {
      const response = await fetch("/api/session");
      return { status: response.status, body: await response.json() as unknown };
    })).toEqual({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await expect(page.locator("#chat-body")).toBeVisible();
    await expect(page.locator("[data-role='chat-empty']")).toBeVisible();
    await expectNoStatus(page);
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("the throttle answers 429 with the rate-limit copy and a later attempt succeeds", async ({ page }) => {
  const ctx: AuthServer = await startAuthServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(ctx.origin);
    await expect(page.locator("[data-role='login']")).toBeVisible();
    const password = page.getByLabel("Password");
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await page.getByLabel("Username").fill(USERNAME);

    await password.fill("wrong-password-1");
    const first = passwordPost(page);
    await submit.click();
    expect((await first).status()).toBe(401);
    await expect(page.locator("[data-role='login-error']")).toHaveText(INVALID_COPY);

    await password.fill("wrong-password-2");
    const second = passwordPost(page);
    await submit.click();
    expect((await second).status()).toBe(401);
    await expect(page.locator("[data-role='login-error']")).toHaveText(INVALID_COPY);

    // The second failure arms a 1 s delay; an immediate third attempt is limited.
    await password.fill(PASSWORD);
    const third = passwordPost(page);
    await submit.click();
    expect((await third).status()).toBe(429);
    await expect(page.locator("[data-role='login-error']")).toHaveText(RATE_LIMIT_COPY);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(password).toHaveValue(PASSWORD);

    await page.waitForTimeout(1_150);
    const fourth = passwordPost(page);
    await submit.click();
    expect((await fourth).status()).toBe(200);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("reload, a new tab and a second browser context each work; the second sign-in does not invalidate the first", async ({ page, context, browser }) => {
  const ctx: AuthServer = await startAuthServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  try {
    await page.goto(ctx.origin);
    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    const tab = await context.newPage();
    await tab.goto(ctx.origin);
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");

    const second = await browser.newContext();
    try {
      const page2 = await second.newPage();
      page2.on("pageerror", error => errors.push(error.message));
      await page2.goto(ctx.origin);
      await expect(page2.locator("#app")).toHaveAttribute("data-state", "unauthorized");
      await expect(page2.locator("[data-role='login']")).toBeVisible();
      await signIn(page2);
      await expect(page2.locator("#app")).toHaveAttribute("data-state", "authorized");

      // Both contexts keep their own independent sessions.
      const firstCookie = (await context.cookies()).find(cookie => cookie.name === "schaltpult_session");
      const secondCookie = (await second.cookies()).find(cookie => cookie.name === "schaltpult_session");
      expect(firstCookie?.value).toBeTruthy();
      expect(secondCookie?.value).toBeTruthy();
      expect(firstCookie?.value).not.toBe(secondCookie?.value);

      await page.reload();
      await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
      await tab.reload();
      await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
      await page2.reload();
      await expect(page2.locator("#app")).toHaveAttribute("data-state", "authorized");
    } finally {
      await second.close();
    }
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("logout revokes the session and the old token, shows the form again, and password sign-in works once more", async ({ page }) => {
  const ctx: AuthServer = await startAuthServer();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const tokenUrl = ctx.server.url;
    const token = new URL(tokenUrl).hash.slice(1);
    expect(token.length).toBeGreaterThan(0);
    await page.goto(tokenUrl);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await page.evaluate(() => location.hash)).toBe("");

    const logoutStatus = await page.evaluate(async () => (await fetch("/api/logout", { method: "POST" })).status);
    expect(logoutStatus).toBe(200);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(page.locator("[data-role='login']")).toBeVisible();
    await expect(statusLine(page)).toHaveCount(0);

    await page.goto(ctx.origin);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(page.locator("[data-role='login']")).toBeVisible();
    const reuse = await page.evaluate(async oldToken => (await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: oldToken }),
    })).status, token);
    expect(reuse).toBe(401);

    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(page.locator("[data-role='login']")).toBeHidden();
    expect(await page.evaluate(() => location.hash)).toBe("");
    expect(errors).toEqual([]);
  } finally {
    await ctx.dispose();
  }
});

test("a logout from another client then sign-in in the same tab shows the mounted chat again without reload", async ({ page, browser }) => {
  const configDir = await mkdtemp(join(tmpdir(), "schaltpult-auth-config-"));
  const projectDir = await realpath(await mkdtemp(join(tmpdir(), "schaltpult-auth-project-")));
  const fixture = await createAuthFixture();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let server: Awaited<ReturnType<typeof startServerWith>> | undefined;
  let other: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    const configPath = join(configDir, "agents.json");
    await writeFile(configPath, JSON.stringify({
      smoke: {
        command: process.execPath,
        args: [SMOKE_AGENT],
        displayName: "Auth Smoke",
        env: { SMOKE_AUTH_MODE: "none" },
      },
    }));
    server = await startServerWith({
      env: {
        HOME: fixture.home,
        SCHALTPULT_AUTH_FILE: fixture.authFile,
        SCHALTPULT_CONFIG: configPath,
      },
    });
    const origin = new URL(server.url).origin;
    await page.goto(origin);
    await expect(page.locator("[data-role='login']")).toBeVisible();
    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    await openChat(page, origin, projectDir, "smoke");
    const chatMount = page.locator("[data-role='chat-mount']");
    await expect(chatMount).toBeVisible();
    await expect(page.locator("#stop-chat")).toBeVisible();

    other = await browser.newContext();
    const otherPage = await other.newPage();
    await otherPage.goto(origin);
    await expect(otherPage.locator("[data-role='login']")).toBeVisible();
    await signIn(otherPage);
    await expect(otherPage.locator("#app")).toHaveAttribute("data-state", "authorized");
    const logoutStatus = await otherPage.evaluate(async () => (await fetch("/api/logout", { method: "POST" })).status);
    expect(logoutStatus).toBe(200);

    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(page.locator("[data-role='login']")).toBeVisible();
    await expect(chatMount).toBeHidden();

    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(chatMount).toBeVisible();
    await expect(page.locator("#stop-chat")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    if (other !== undefined) await other.close().catch(() => {});
    if (server !== undefined) await server.dispose().catch(() => {});
    await fixture.dispose().catch(() => {});
    await rm(configDir, { recursive: true, force: true }).catch(() => {});
    await rm(projectDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("a logout after a change of project shows the sign-in form", async ({ page }) => {
  const ctx = await startAuthServer();
  const [one, two] = [join(ctx.fixture.root, "one"), join(ctx.fixture.root, "two")];
  await mkdir(one);
  await mkdir(two);
  try {
    await page.goto(ctx.origin);
    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    // A tab that showed a project before gets that place back by a switch.
    await openProject(page, ctx.origin, one);
    await page.evaluate(() => { (window as unknown as { sameDocument: boolean }).sameDocument = true; });
    const first = await page.locator("#app").getAttribute("data-project");
    await openProject(page, ctx.origin, two);
    await expect(page.locator("#app")).not.toHaveAttribute("data-project", first!);
    const probes: string[] = [];
    page.on("request", request => { if (request.url().endsWith("/api/session")) probes.push(request.method()); });
    const switched = page.waitForEvent("websocket");
    await page.locator("#projects-toggle").click();
    await page.locator(`#recents li[data-project-id="${first}"] .open-recent`).click();
    await switched;
    await expect(page.locator("#app")).toHaveAttribute("data-project", first!, { timeout: 15_000 });
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(probes, "the next app did not ask").toEqual([]);
    expect(await page.evaluate(async () => (await fetch("/api/logout", { method: "POST" })).status)).toBe(200);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(page.locator("[data-role='login']")).toBeVisible();
    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
  } finally { await ctx.dispose(); }
});

test("a server without an auth file keeps the empty unauthorized surface and advertises no login methods", async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "schaltpult-no-auth-"));
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const server = await startServerWith({ env: { HOME: home } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(new URL(server.url).origin);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "unauthorized");
    await expect(page.locator("[data-role='login']")).toBeHidden();
    await expect(page.locator("[data-role='chat-empty']")).toBeVisible();
    await expect(statusLine(page)).toHaveText("Not authorized");
    expect(await page.evaluate(async () => {
      const response = await fetch("/api/session");
      return { status: response.status, body: await response.json() as unknown };
    })).toEqual({ status: 401, body: { error: "unauthorized", loginMethods: [] } });
    expect(await page.evaluate(async () => (await fetch("/api/session/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "not-a-real-password" }),
    })).status)).toBe(404);
    expect(server.stderr().join("\n")).not.toContain("password sign-in enabled");
    expect(errors).toEqual([]);
  } finally {
    await server.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
