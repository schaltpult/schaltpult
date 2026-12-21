// BH-3: a settings change made while the connection is reconnecting is
// refused locally (never silently dropped and never wedged in flight), the
// control reverts to its committed value, and a later online change of the
// same key reaches server truth that a second tab reads. Real server, real
// Chromium, real child agent.
import { expect, type WebSocketRoute } from "@playwright/test";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { clickHeaderMenu } from "./support/headerMenu";
import { openChat } from "./support/openChat";
import { sentFrames } from "./support/frames";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const selectOf = (page: import("@playwright/test").Page, key: string) =>
  page.locator(`#settings-list li[data-key='${key}'] [data-role='settings-value']`);

async function choose(page: import("@playwright/test").Page, key: string, value: string): Promise<void> {
  await selectOf(page, key).evaluate((el, next) => {
    const select = el as HTMLSelectElement;
    select.value = next;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

test("a settings change while reconnecting is refused and reverted, and a later online save persists", async ({ page }) => {
  test.setTimeout(90_000);
  const configDir = await mkdtemp(join(tmpdir(), "acp-settings-reconnect-"));
  await writeFile(join(configDir, "agents.json"), JSON.stringify({
    smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent" },
  }), "utf8");
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
  const frames = sentFrames(page);
  const streams: WebSocketRoute[] = [];
  let held: WebSocketRoute | undefined;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (streams.length === 1) ws.connectToServer();
    else held = ws;
  });
  try {
    const project = await realpath(await mkdtemp(join(tmpdir(), "acp-settings-reconnect-project-")));
    await openChat(page, server.url, project, "smoke");
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await clickHeaderMenu(page, "Settings");
    await expect(selectOf(page, "autoApprovePermissions")).toHaveValue("ask");

    // Drop the stream and reopen Settings while the machine is reconnecting.
    await streams[0]!.close({ code: 1011, reason: "transient test close" });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "reconnecting", { timeout: 5_000 });
    await expect(page.locator("#settings-panel")).toBeHidden();
    await clickHeaderMenu(page, "Settings");
    await expect(selectOf(page, "autoApprovePermissions")).toBeVisible();
    await expect(selectOf(page, "autoApprovePermissions")).toHaveAttribute("aria-disabled", "true");

    // A native popup choice commits through `change` (not swallowed by gating).
    await choose(page, "autoApprovePermissions", "allowAll");
    await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "refused");
    await expect(page.locator("#settings-status")).toContainText(/reconnecting/i);
    await expect(page.locator("#settings-status")).not.toContainText(/Saving/);
    await expect(selectOf(page, "autoApprovePermissions")).toHaveValue("ask");

    // Release the reconnect: nothing unsaved reached the socket.
    await expect.poll(() => held !== undefined, { timeout: 10_000 }).toBe(true);
    const upstream = held!.connectToServer();
    held!.onMessage(message => { upstream.send(message); });
    await expect(page.locator("#app")).toHaveAttribute("data-connection", "live", { timeout: 20_000 });
    await page.waitForTimeout(1000);
    expect(frames.filter(frame => frame.command === "settings/save" || frame.command === "settings/remove")).toEqual([]);
    await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "refused");
    await expect(selectOf(page, "autoApprovePermissions")).toHaveValue("ask");

    // Online, the same key saves globally and reaches server truth.
    await page.locator("#settings-scope-switch").getByRole("radio", { name: "Global", exact: true }).click();
    await choose(page, "autoApprovePermissions", "allowAll");
    await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "saved", { timeout: 10_000 });
    expect(frames.some(frame => frame.command === "settings/save" && frame.key === "autoApprovePermissions" && frame.value === "allowAll")).toBe(true);

    // A second tab reads the persisted value from the server.
    const other = await page.context().newPage();
    await other.goto(server.url);
    await expect(other.locator("#app")).toHaveAttribute("data-state", "authorized", { timeout: 15_000 });
    await clickHeaderMenu(other, "Settings");
    await expect(selectOf(other, "autoApprovePermissions")).toHaveValue("allowAll");
    expect(errors).toEqual([]);
  } finally {
    await server.dispose();
  }
});
