// 43-06 (D-01/D-04/D-18): real-Chromium evidence for the gesture-bound URL
// opener, the genuinely blocked return, the form lifecycle, completion and
// refresh reachability. Runs against the real standalone server + real ACP
// agent process, with elicitation support injected at construction through
// 43-05's seam (the shipped literal is still off; 43-06 Task 3 flips it only
// after this file is green). No DOM stubs, no Mocha exit: every test disposes
// the server even when setup throws.
import { expect, chromium, type Page } from "@playwright/test";
import { sentFrames } from "./support/frames";
import { openChat as openChatShared } from "./support/openChat";
import { mkdtemp, writeFile, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { createMarkerReader } from "../../support/serverWaits.js";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/elicitationSmokeAgent.ts");
const TARGET_URL = "https://example.com/elicitation-target";

// T-43-08: arm Chromium's real popup blocking. Playwright normally launches
// with --disable-popup-blocking, which would make the blocked case unable to
// fail. The blocked test then clicks without transient activation (post-reload
// page.evaluate), so a null window.open is a real blocker return.
test.use({ launchOptions: { ignoreDefaultArgs: ["--disable-popup-blocking"] } });

type WireFrame = { command?: string; [key: string]: unknown };

async function elicitationServer() {
  const configDir = await mkdtemp(join(tmpdir(), "acp-elicit-"));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "smoke-marker.log");
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-project-")));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName: "Elicitation Agent",
      env: { SMOKE_MARKER: markerPath, SMOKE_URL: TARGET_URL },
    },
  }));
  // 43-05 seam: the evidence server advertises form+url at construction while
  // the shipped literal stays off. Task 3 flips the literal after this is green.
  const server = await startServerWith({
    env: { SCHALTPULT_CONFIG: configPath },
    scriptArgs: ["--port", "0", "--elicit", "form,url"],
  });
  const markerLines = createMarkerReader(markerPath);
  return { server, project, markerLines, dispose: () => server.dispose() };
}

type Ctx = Awaited<ReturnType<typeof elicitationServer>>;

async function openChat(page: Page, ctx: Ctx): Promise<void> {
  await openChatShared(page, ctx.server.url, ctx.project);
}

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");

async function prompt(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

const urlCard = (page: Page) => page.locator("#app .elicitation-card").filter({ hasText: "Agent wants to open a website" }).first();
const formCard = (page: Page) => page.locator("#app .elicitation-card").filter({ hasText: "Agent asks" }).first();
const openButton = (page: Page) => urlCard(page).getByRole("button", { name: "Open in browser" });

async function answerMarker(ctx: Ctx, action: string): Promise<Record<string, unknown> | undefined> {
  const lines = await ctx.markerLines();
  const line = lines.find(l => l.startsWith("elicitation-answer:"));
  if (line === undefined) return undefined;
  const parsed = JSON.parse(line.slice("elicitation-answer:".length)) as Record<string, unknown>;
  return parsed.action === action ? parsed : undefined;
}

test("a trusted click opens the real URL in a new tab, sends exactly one opened result, then accepts", async ({ page, context }) => {
  const ctx = await elicitationServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "please elicit url");
    await expect(urlCard(page)).toBeVisible();
    await expect(urlCard(page).locator(".url-host")).toHaveText("example.com");
    await expect(page.locator("#app .url-warning")).toHaveCount(0);

    // Trusted click → the opener runs inside the gesture and returns a handle.
    const opened = context.waitForEvent("page");
    await openButton(page).click();
    const nextPage = await opened;
    expect(nextPage.url()).toContain(TARGET_URL);
    await nextPage.close();

    await expect.poll(() => frames.filter(f => f.command === "chat/url-open-result").length).toBe(1);
    const result = frames.find(f => f.command === "chat/url-open-result")!;
    expect(result.outcome).toBe("opened");
    expect(result.url).toBeUndefined();
    expect(frames.filter(f => f.command === "chat/elicitation-answer")).toHaveLength(0);

    // Acceptance is not completion: Opened + Waiting until elicitation/complete.
    const settled = page.locator("#app .elicitation-card.frozen").filter({ hasText: "Agent wants to open a website" }).first();
    await expect(settled).toBeVisible();
    await expect(settled).toContainText("Opened");
    await expect(settled).toContainText("Waiting for the website to finish");

    await prompt(page, "please elicit complete");
    await expect(settled).toContainText("Interaction finished");
    await expect.poll(async () => (await ctx.markerLines()).filter(l => l === "elicitation-complete")).toHaveLength(1);
    await expect.poll(async () => (await answerMarker(ctx, "accept")) !== undefined).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a genuinely blocked open shows the inline failure, re-enables Open, and sends zero accepts", async () => {
  const ctx = await elicitationServer();
  // T-43-08: Playwright's headless Chromium does not enforce activation-based
  // popup blocking (a gestureless window.open still returns a handle), so
  // ignoreDefaultArgs alone would make this test unable to fail. This browser
  // is launched with a real browser-level new-contents block: window.open
  // returns null for every caller, which is the blocked return the app must
  // treat as a failure. The post-reload evaluate click below still exercises
  // the no-transient-activation path.
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({
      ignoreDefaultArgs: ["--disable-popup-blocking"],
      args: ["--block-new-web-contents"],
    });
    const page = await browser.newPage();
    const frames = sentFrames<WireFrame>(page);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await openChat(page, ctx);
    await prompt(page, "please elicit url");
    await expect(urlCard(page)).toBeVisible();
    // A reload drops transient activation: the synthetic click below has none,
    // and the browser-level new-contents block makes window.open return null.
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(urlCard(page)).toBeVisible();
    await page.evaluate(() => {
      const button = [...document.querySelectorAll<HTMLButtonElement>("#app .elicitation-card button")]
        .find(b => b.textContent === "Open in browser");
      button?.click();
    });

    await expect.poll(() => frames.filter(f => f.command === "chat/url-open-result").length).toBe(1);
    expect(frames.find(f => f.command === "chat/url-open-result")!.outcome).toBe("blocked");
    // Blocked is never acceptance: zero answer frames, zero accept markers.
    expect(frames.filter(f => f.command === "chat/elicitation-answer")).toHaveLength(0);
    await expect.poll(async () => (await answerMarker(ctx, "accept")) === undefined).toBe(true);
    await expect(urlCard(page).locator(".url-failure")).toContainText("Couldn't open example.com");
    // B6: the failure result rebuilds the card and re-enables Open for retry.
    await expect(openButton(page)).toBeEnabled();

    // Retry is operational: a trusted click attempts a fresh open (still
    // browser-blocked here) and reports blocked again, never an accept.
    await openButton(page).click();
    await expect.poll(() => frames.filter(f => f.command === "chat/url-open-result").length).toBe(2);
    expect(frames.filter(f => f.command === "chat/url-open-result")[1].outcome).toBe("blocked");
    expect(frames.filter(f => f.command === "chat/elicitation-answer")).toHaveLength(0);
    await expect.poll(async () => (await answerMarker(ctx, "accept")) === undefined).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await ctx.dispose();
  }
});

test("form defaults prefill, required validation blocks Send, review keeps values, Confirm sends once", async ({ page }) => {
  const ctx = await elicitationServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "please elicit form");
    await expect(formCard(page)).toBeVisible();

    const note = formCard(page).locator("input[data-field-name='note']");
    await expect(note).toHaveValue("hello");
    await expect(formCard(page).locator("input[data-field-name='count']")).toHaveValue("3");
    await expect(formCard(page).locator("input[data-field-name='urgent']")).toBeChecked();
    await expect(formCard(page).locator("input[data-field-name='priority'][value='low']")).toBeChecked();

    // Host-shaped validation first: a required field emptied blocks the accept.
    await note.fill("");
    await formCard(page).getByRole("button", { name: "Send", exact: true }).click();
    await expect(formCard(page).locator(".field-error").first()).not.toHaveText("");
    expect(frames.filter(f => f.command === "chat/elicitation-answer")).toHaveLength(0);

    await note.fill("release notes");
    await formCard(page).locator("input[data-field-name='count']").fill("7");
    await formCard(page).locator("input[data-field-name='priority'][value='high']").check();
    await formCard(page).getByRole("button", { name: "Send", exact: true }).click();
    // D-08: 4+ mixed fields review the exact primitives.
    await expect(formCard(page).getByText("You are sending:")).toBeVisible();
    await expect(formCard(page).locator(".mono", { hasText: "Note: release notes" })).toBeVisible();
    await expect(formCard(page).locator(".mono", { hasText: "Count: 7" })).toBeVisible();
    await expect(formCard(page).locator(".mono", { hasText: "Priority: high" })).toBeVisible();
    // Back returns to the editable form with values intact.
    await formCard(page).getByRole("button", { name: "Back", exact: true }).click();
    await expect(formCard(page).locator("input[data-field-name='note']")).toHaveValue("release notes");
    await expect(formCard(page).locator("input[data-field-name='count']")).toHaveValue("7");
    // Confirm sends exactly once.
    await formCard(page).getByRole("button", { name: "Send", exact: true }).click();
    await formCard(page).getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(() => frames.filter(f => f.command === "chat/elicitation-answer").length).toBe(1);
    await expect.poll(async () => (await answerMarker(ctx, "accept")) !== undefined).toBe(true);
    const answer = await answerMarker(ctx, "accept");
    expect(answer?.content).toEqual({ note: "release notes", count: 7, urgent: true, priority: "high" });
    await expect(page.locator("#app .elicitation-card.frozen").filter({ hasText: "Agent asks" })).toContainText("Answered");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("explicit Decline and Cancel each settle once and never send an accept", async ({ page }) => {
  const ctx = await elicitationServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "please elicit form");
    await formCard(page).getByRole("button", { name: "Decline", exact: true }).click();
    await expect.poll(() => frames.filter(f => f.command === "chat/elicitation-answer").length).toBe(1);
    await expect.poll(async () => (await answerMarker(ctx, "decline")) !== undefined).toBe(true);
    await expect(page.locator("#app .elicitation-card.frozen").filter({ hasText: "Agent asks" })).toContainText("Declined");

    await prompt(page, "please elicit url");
    await urlCard(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => frames.filter(f => f.command === "chat/elicitation-answer").length).toBe(2);
    await expect.poll(async () => {
      const lines = await ctx.markerLines();
      return lines.some(l => l.startsWith("elicitation-answer:") && JSON.parse(l.slice("elicitation-answer:".length)).action === "cancel");
    }).toBe(true);
    expect(frames.filter(f => f.command === "chat/url-open-result")).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unsupported required field disables accept, names the gap, and only Decline/Cancel settle", async ({ page }) => {
  const ctx = await elicitationServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "please elicit gap");
    await expect(formCard(page)).toBeVisible();
    const notice = formCard(page).locator(".form-unsupported");
    await expect(notice).toHaveAttribute("role", "note");
    await expect(notice).toContainText("weird");
    await expect(formCard(page).getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expect(formCard(page).locator("input[data-field-name='known']")).toBeDisabled();
    await formCard(page).getByRole("button", { name: "Decline", exact: true }).click();
    await expect.poll(() => frames.filter(f => f.command === "chat/elicitation-answer").length).toBe(1);
    expect(frames.filter(f => f.command === "chat/elicitation-answer")[0].action).toBe("decline");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("an unconstructable form offers Decline/Cancel only and never auto-cancels", async ({ page }) => {
  const ctx = await elicitationServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "please elicit unconstructable");
    await expect(formCard(page)).toBeVisible();
    await expect(formCard(page).locator(".form-unconstructable")).toBeVisible();
    await expect(formCard(page).getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
    await expect(formCard(page).getByRole("button", { name: "Decline", exact: true })).toBeVisible();
    await expect(formCard(page).getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    // Still pending: no automatic settlement while the card is visible.
    expect(frames.filter(f => f.command === "chat/elicitation-answer")).toHaveLength(0);
    await formCard(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => frames.filter(f => f.command === "chat/elicitation-answer").length).toBe(1);
    expect(frames.filter(f => f.command === "chat/elicitation-answer")[0].action).toBe("cancel");
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});

test("a pending form survives a refresh with its values restored and is still answerable", async ({ page }) => {
  const ctx = await elicitationServer();
  const frames = sentFrames<WireFrame>(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await openChat(page, ctx);
    await prompt(page, "please elicit form");
    await formCard(page).locator("input[data-field-name='note']").fill("tab-local edit");
    await page.reload();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await expect(formCard(page)).toBeVisible();
    // 49-10 (D-02/D-06): the server-held tab context restores the value a
    // refresh used to reset to the declared default.
    await expect(formCard(page).locator("input[data-field-name='note']")).toHaveValue("tab-local edit");
    // ...and the pending request is still reachable and answerable.
    await formCard(page).locator("input[data-field-name='note']").fill("after refresh");
    await formCard(page).getByRole("button", { name: "Send", exact: true }).click();
    await formCard(page).getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(() => frames.filter(f => f.command === "chat/elicitation-answer").length).toBe(1);
    await expect.poll(async () => (await answerMarker(ctx, "accept")) !== undefined).toBe(true);
    expect(errors).toEqual([]);
  } finally { await ctx.dispose(); }
});
