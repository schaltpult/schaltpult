// Username/password sign-in in a real browser against the real standalone
// server. Each test owns its temp auth.json (mode 0600), a temp HOME so the
// developer's ~/.config/schaltpult/auth.json never leaks into a run, and its
// own `--port 0` server.

import { clickHeaderMenu } from "./support/headerMenu.js";
import { expect, type Page } from "@playwright/test";
import { randomBytes, scryptSync } from "node:crypto";
import { chmod, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { expectNoStatus, statusLine } from "../support/messageBar";
import { openChat, openProject } from "./support/openChat";
import { composer } from "./support/composer";
import { settleWindow } from "../support/waits.js";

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
  const root = await tempDir("schaltpult-auth-");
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

async function startAuthServer(options: { agents?: Record<string, unknown>; env?: Record<string, string> } = {}) {
  const fixture = await createAuthFixture();
  let configDir: string | undefined;
  try {
    if (options.agents !== undefined) {
      configDir = await tempDir("schaltpult-auth-config-");
      await writeFile(join(configDir, "agents.json"), JSON.stringify(options.agents));
    }
    const server = await startServerWith({
      env: {
        HOME: fixture.home,
        SCHALTPULT_AUTH_FILE: fixture.authFile,
        ...(configDir === undefined ? {} : { SCHALTPULT_CONFIG: join(configDir, "agents.json") }),
        ...options.env,
      },
    });
    return {
      fixture,
      server,
      origin: new URL(server.url).origin,
      dispose: async () => {
        await server.dispose();
        if (configDir !== undefined) await rm(configDir, { recursive: true, force: true });
        await fixture.dispose();
      },
    };
  } catch (error) {
    if (configDir !== undefined) await rm(configDir, { recursive: true, force: true }).catch(() => {});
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
    const session = cookies.find(cookie => cookie.name.startsWith("schaltpult_session_"));
    expect(session).toMatchObject({ httpOnly: true, sameSite: "Strict", path: "/" });
    expect(await page.evaluate(async () => {
      const response = await fetch("/api/session");
      return { status: response.status, body: await response.json() as unknown };
    })).toEqual({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await expect(page.locator("#chat-body")).toBeVisible();
    await expect(page.locator("[data-role='chat-empty']")).toBeVisible();
    await expectNoStatus(page);
  } finally {
    await ctx.dispose();
  }
});

test("the throttle answers 429 with the rate-limit copy and a later attempt succeeds", async ({ page }) => {
  const ctx: AuthServer = await startAuthServer();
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

    // The server throttle is a real 1 s window; wait it out deterministically.
    await settleWindow(page, 1_150, "password auth 1 s rate-limit window");
    const fourth = passwordPost(page);
    await submit.click();
    expect((await fourth).status()).toBe(200);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  } finally {
    await ctx.dispose();
  }
});

test("reload, a new tab and a second browser context each work; the second sign-in does not invalidate the first", async ({ page, context, browser }) => {
  const ctx: AuthServer = await startAuthServer();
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
      await page2.goto(ctx.origin);
      await expect(page2.locator("#app")).toHaveAttribute("data-state", "unauthorized");
      await expect(page2.locator("[data-role='login']")).toBeVisible();
      await signIn(page2);
      await expect(page2.locator("#app")).toHaveAttribute("data-state", "authorized");

      // Both contexts keep their own independent sessions.
      const firstCookie = (await context.cookies()).find(cookie => cookie.name.startsWith("schaltpult_session_"));
      const secondCookie = (await second.cookies()).find(cookie => cookie.name.startsWith("schaltpult_session_"));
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
  } finally {
    await ctx.dispose();
  }
});

test("logout revokes the session and the old token, shows the form again, and password sign-in works once more", async ({ page }) => {
  const ctx: AuthServer = await startAuthServer();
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
  } finally {
    await ctx.dispose();
  }
});

test("a logout from another client then sign-in in the same tab shows the mounted chat again without reload", async ({ page, browser }) => {
  const projectDir = await realpath(await tempDir("schaltpult-auth-project-"));
  const ctx = await startAuthServer({
    agents: {
      smoke: {
        command: process.execPath,
        args: [SMOKE_AGENT],
        displayName: "Auth Smoke",
        env: { SMOKE_AUTH_MODE: "none" },
      },
    },
  });
  let other: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    await page.goto(ctx.origin);
    await expect(page.locator("[data-role='login']")).toBeVisible();
    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    await openChat(page, ctx.origin, projectDir, "smoke");
    const chatMount = page.locator("[data-role='chat-mount']");
    await expect(chatMount).toBeVisible();
    await expect(page.locator("#stop-chat")).toBeVisible();

    other = await browser.newContext();
    const otherPage = await other.newPage();
    await otherPage.goto(ctx.origin);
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
  } finally {
    if (other !== undefined) await other.close().catch(() => {});
    await ctx.dispose().catch(() => {});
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
    await page.locator(`#recents li[data-project-id="${first}"] [data-role='open-recent']`).click();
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
  const root = await tempDir("schaltpult-no-auth-");
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const server = await startServerWith({ env: { HOME: home } });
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
  } finally {
    await server.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("another device goes to the project and the chat of the first one after its sign-in", async ({ page, browser }) => {
  const ctx = await startAuthServer({ agents: { smoke: { command: process.execPath, args: [SMOKE_AGENT] } } });
  const project = await realpath(await tempDir("schaltpult-auth-project-"));
  const phone = await browser.newContext({ viewport: { width: 390, height: 800 } });
  try {
    await openChat(page, ctx.server.url, project);
    const projectId = await page.locator("#app").getAttribute("data-project");
    const chatId = await page.locator("#app .selected[data-chat-id]").first().getAttribute("data-chat-id");
    expect(chatId).toBeTruthy();
    const other = await phone.newPage();
    await other.goto(ctx.origin);
    await signIn(other);
    await expect(other.locator("#app")).toHaveAttribute("data-project", projectId!);
    await expect(other.locator(`#app .selected[data-chat-id="${chatId}"]`).first()).toBeAttached();
    await expect(composer(other)).toBeVisible();
  } finally { await phone.close(); await ctx.dispose(); }
});

test("Signed-in devices: one browser signs another out, then itself", async ({ page, browser }) => {
  const ctx: AuthServer = await startAuthServer();
  const other = await browser.newContext();
  try {
    await page.goto(ctx.origin);
    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const phone = await other.newPage();
    await phone.goto(ctx.origin);
    await signIn(phone);
    await expect(phone.locator("#app")).toHaveAttribute("data-state", "authorized");

    await clickHeaderMenu(page, "Settings");
    const devices = page.locator("#settings-devices [data-role='device']");
    await expect(devices).toHaveCount(2);
    await expect(devices.first()).toContainText("(this device)");
    await expect(devices.nth(1)).toContainText("Connected now");

    await devices.nth(1).getByRole("button").click();
    await page.locator("[data-role='confirm-cancel']").click();
    await expect(devices).toHaveCount(2);
    await expect(phone.locator("#app")).toHaveAttribute("data-state", "authorized");
    await devices.nth(1).getByRole("button").click();
    await page.locator("[data-role='confirm-accept']").click();
    await expect(devices).toHaveCount(1);
    await expect(page.locator("[data-role='devices-status']")).toHaveText("The device is signed out.");
    await expect(phone.locator("[data-role='login']")).toBeVisible();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");

    await devices.first().getByRole("button").click();
    await page.locator("[data-role='confirm-accept']").click();
    await expect(page.locator("[data-role='login']")).toBeVisible();
  } finally {
    await other.close();
    await ctx.dispose();
  }
});

test("two servers on one host name do not sign each other out", async ({ page, context }) => {
  const first: AuthServer = await startAuthServer();
  let second: AuthServer | undefined;
  try {
    second = await startAuthServer();
    await page.goto(first.origin);
    await signIn(page);
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    const tab = await context.newPage();
    await tab.goto(second.origin);
    await signIn(tab);
    await expect(tab.locator("#app")).toHaveAttribute("data-state", "authorized");
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  } finally {
    await first.dispose();
    await second?.dispose();
  }
});
