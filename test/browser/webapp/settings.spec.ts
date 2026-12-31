// 44-04 (SET-01..04, G-BROWSER, PAR-046/PAR-058): the dedicated settings view
// and the root-chat approval toggle against the real standalone server and
// real Chromium. Every case drives caller-owned config/state roots and disposes
// its server in `finally` (a spawned server is killed by the harness on a
// failed setup, so a setup throw cannot leak a handle into Mocha).
import { expect } from "@playwright/test";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { startServerWith, test, tempDir } from "./support/serverHarness";
import { chooseUrl, openChat } from "./support/openChat";
import { typePrompt } from "./support/composer";
import {
  chooseScope,
  expectRowSaved,
  joinLiveChat,
  openSettings,
  pendingCard,
  readJson,
  row,
  scopeSwitch,
  selectProject,
  setValue,
  settingsServer,
  withChatServer,
  withSettingsPage,
} from "./support/settingsFixture";

test("defaults, precedence, 0 disabling and invalid input in one real settings view", async ({ page }) => {
  await withSettingsPage(page, {}, async ctx => {
    const fixture = ctx.fixture;

      // One scope switch at the top defaults to This project while a project is open.
      await expect(scopeSwitch(page).getByRole("radio", { name: "This project", exact: true })).toHaveAttribute("aria-checked", "true");
      await expect(scopeSwitch(page).getByRole("radio", { name: "Global", exact: true })).toHaveAttribute("aria-checked", "false");

      // Shipped defaults add no effective line; the info button's title and
      // description carry the full layer list.
      await expect(page.locator("#settings-list [data-role='settings-effective']")).toHaveCount(0);
      const permInfo = row(page, "autoApprovePermissions").locator("[data-role='settings-layers-info']");
      await expect(permInfo).toHaveAttribute("aria-describedby", "settings-layers-autoApprovePermissions");
      await expect(permInfo).toHaveAttribute("title", /Default: Ask \(shipped\)/);
      expect(await permInfo.getAttribute("title")).toBe(
        await page.locator("#settings-layers-autoApprovePermissions").textContent(),
      );

      // One row per setting: no Save buttons and no per-row scope selects render.
      await expect(page.locator("#settings-panel").getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
      await expect(page.locator("#settings-list [data-role='settings-save']")).toHaveCount(0);
      await expect(page.locator("#settings-list [data-role='settings-scope']")).toHaveCount(0);

      // Validate-before-persist: non-numeric, negative and over the bound are
      // all refused visibly with no command and no file change.
      const inactivity = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await inactivity.fill("abc");
      await inactivity.press("Enter");
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "refused");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-invalid']")).toBeVisible();
      await inactivity.fill("-1");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-invalid']")).toBeHidden();
      await inactivity.press("Enter");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-invalid']")).toBeVisible();
      await inactivity.fill("90000");
      await inactivity.press("Enter");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-invalid']")).toBeVisible();
      expect(await readJson(fixture.settingsPath).catch(() => undefined)).toBeUndefined();

      // 0 is a stored value meaning disabled — distinct from absent/default.
      await chooseScope(page, "global");
      await inactivity.fill("0");
      await inactivity.press("Enter");
      await expectRowSaved(page, "inactivityWarningSeconds");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-effective']")).toHaveCount(0);
      await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("Global: 0 seconds (disabled)");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-row-reset']")).toBeVisible();
      const stored = await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath);
      expect(stored.version).toBe(1);
      expect(stored.settings.inactivityWarningSeconds).toBe(0);

      // A project override wins over the global layer and names itself.
      await chooseScope(page, "project");
      await inactivity.fill("120");
      await inactivity.press("Enter");
      await expectRowSaved(page, "inactivityWarningSeconds");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-effective']")).toHaveCount(0);
      await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("This project: 120 seconds");

      // Approval can be set per project; the layers info lists every layer.
      await chooseScope(page, "project");
      await setValue(page, "autoApprovePermissions", "allowAll");
      await expectRowSaved(page, "autoApprovePermissions");
      await expect(row(page, "autoApprovePermissions").locator("[data-role='settings-effective']")).toHaveCount(0);
      await expect(page.locator("#settings-layers-autoApprovePermissions")).toContainText("This project: Allow all");
      await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("Global: 0 seconds (disabled)");

      // Busy-send default is a project-scoped select with Queue / Send now.
      await chooseScope(page, "project");
      await setValue(page, "busySendMode", "sendNow");
      await expectRowSaved(page, "busySendMode");
      await expect(row(page, "busySendMode").locator("[data-role='settings-effective']")).toHaveCount(0);
      await expect(page.locator("#settings-layers-busySendMode")).toContainText("This project: Send now");

      const configuration = await readJson<{ version: number; records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      );
      const projectId = (await page.locator("#app").getAttribute("data-project"))!;
      const record = configuration.records.find(candidate => candidate.projectId === projectId);
      expect(record?.settings.inactivityWarningSeconds).toBe(120);
      expect(record?.settings.autoApprovePermissions).toBe("allowAll");
      expect(record?.settings.busySendMode).toBe("sendNow");
  });
});

test("changing a select saves with the top scope, Undo restores or removes, and Reset shows only for a stored value", async ({ page }) => {
  await withSettingsPage(page, { settings: { busySendMode: "queue" } }, async ctx => {
    const fixture = ctx.fixture;
    const projectId = ctx.projectId;

      const projectRadio = scopeSwitch(page).getByRole("radio", { name: "This project", exact: true });
      const globalRadio = scopeSwitch(page).getByRole("radio", { name: "Global", exact: true });
      await expect(projectRadio).toHaveAttribute("aria-checked", "true");
      await expect(globalRadio).toHaveAttribute("aria-checked", "false");
      await expect(page.locator("#settings-panel").getByRole("button", { name: "Save", exact: true })).toHaveCount(0);

      // Reset appears only when the selected scope has a stored value: busySendMode
      // is stored globally and not on this project.
      await expect(row(page, "busySendMode").locator("[data-role='settings-row-reset']")).toHaveCount(0);
      await expect(row(page, "autoApprovePermissions").locator("[data-role='settings-row-reset']")).toHaveCount(0);
      await globalRadio.click();
      await expect(globalRadio).toHaveAttribute("aria-checked", "true");
      await expect(row(page, "busySendMode").locator("[data-role='settings-row-reset']")).toBeVisible();
      await expect(row(page, "autoApprovePermissions").locator("[data-role='settings-row-reset']")).toHaveCount(0);

      // Changing a select sends the save intent with the top scope (Global).
      const busy = row(page, "busySendMode").locator("[data-role='settings-value']");
      await busy.selectOption("sendNow");
      await expectRowSaved(page, "busySendMode");
      await expect(busy).toHaveValue("sendNow");
      await expect(row(page, "busySendMode").locator("[data-role='settings-row-status']")).toContainText("Saved");
      await expect(row(page, "busySendMode").locator("[data-role='settings-undo']")).toBeVisible();
      let stored = await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath);
      expect(stored.settings.busySendMode).toBe("sendNow");

      // Undo restores the previous stored value at that scope.
      await row(page, "busySendMode").locator("[data-role='settings-undo']").click();
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "saved");
      await expect(busy).toHaveValue("queue");
      await expect.poll(async () => (await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath)).settings.busySendMode).toBe("queue");

      // Undo at a scope with no stored value removes the stored value again.
      const autoApprove = row(page, "autoApprovePermissions").locator("[data-role='settings-value']");
      await autoApprove.selectOption("allowAll");
      await expectRowSaved(page, "autoApprovePermissions");
      await expect.poll(async () => (await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath)).settings.autoApprovePermissions).toBe("allowAll");
      await row(page, "autoApprovePermissions").locator("[data-role='settings-undo']").click();
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "removed");
      await expect.poll(async () => (await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath)).settings.autoApprovePermissions).toBeUndefined();
      await expect(autoApprove).toHaveValue("");
      await expect(autoApprove.locator("option:checked")).toHaveText("Not set, inherits Ask");

      // Reset removes the stored value of the selected scope; it is a quiet text
      // button and disappears once the layer is empty.
      const reset = row(page, "busySendMode").locator("[data-role='settings-row-reset']");
      await expect(reset).toBeVisible();
      await expect(reset).toHaveText("Reset");
      await reset.click();
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "removed");
      await expect.poll(async () => (await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath)).settings.busySendMode).toBeUndefined();
      await expect(reset).toHaveCount(0);

      // Nothing was written to the project layer.
      const configuration = await readJson<{ records: Array<{ projectId: string; settings?: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      ).catch(() => ({ records: [] }));
      const record = configuration.records.find(candidate => candidate.projectId === projectId);
      expect(record?.settings?.busySendMode).toBeUndefined();
      expect(record?.settings?.autoApprovePermissions).toBeUndefined();
  });
});

test("a stale settings save keeps mine beside the current value and resolves only through explicit actions", async ({ page, context }) => {
  await withSettingsPage(page, {}, async ctx => {
    const fixture = ctx.fixture;

      const second = await context.newPage();
      await second.goto(chooseUrl(fixture.server.url));
      await second.locator("#projects-toggle").click();
      await second.locator("#recents li [data-role='open-recent']").first().click();
      await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
      await openSettings(second);

      // Both tabs edit before either saves; the first save wins and the late
      // form keeps its captured revision even though a broadcast arrived.
      const valueA = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      const valueB = row(second, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await valueA.fill("400");
      await valueB.fill("500");
      await valueA.press("Enter");
      await expectRowSaved(page, "inactivityWarningSeconds");
      // The broadcast marks the dirty draft as changed but keeps its stale revision.
      await expect(second.locator("#settings-notice")).toBeVisible();
      await expect(valueB).toHaveValue("500");
      await valueB.press("Enter");
      await expect(second.locator("#settings-status")).toHaveAttribute("data-result", "stale");
      await expect(second.locator("#settings-conflict")).toBeVisible();
      await expect(second.locator("[data-role='settings-current']")).toContainText("400 seconds");
      // The user's value stays in the form; nothing was written.
      await expect(row(second, "inactivityWarningSeconds").locator("[data-role='settings-value']")).toHaveValue("500");
      let configuration = await readJson<{ records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      );
      let projectId = (await page.locator("#app").getAttribute("data-project"))!;
      expect(configuration.records.find(candidate => candidate.projectId === projectId)?.settings.inactivityWarningSeconds).toBe(400);

      // Apply mine with the current revision re-submits the user's value.
      await second.locator("[data-role='settings-apply-mine']").click();
      await expect(second.locator("#settings-status")).toHaveAttribute("data-result", "saved");
      configuration = await readJson<{ records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      );
      expect(configuration.records.find(candidate => candidate.projectId === projectId)?.settings.inactivityWarningSeconds).toBe(500);

      // A second race: Use current adopts the returned value and writes nothing.
      await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("This project: 500 seconds");
      const valueA2 = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      const valueB2 = row(second, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await valueA2.fill("600");
      await valueB2.fill("700");
      await valueA2.press("Enter");
      await expectRowSaved(page, "inactivityWarningSeconds");
      await valueB2.press("Enter");
      await expect(second.locator("#settings-status")).toHaveAttribute("data-result", "stale");
      await second.locator("[data-role='settings-use-current']").click();
      await expect(row(second, "inactivityWarningSeconds").locator("[data-role='settings-value']")).toHaveValue("600");
      configuration = await readJson<{ records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      );
      expect(configuration.records.find(candidate => candidate.projectId === projectId)?.settings.inactivityWarningSeconds).toBe(600);
  });
});

test("a broadcast keeps a dirty draft and shows the settings-changed notice", async ({ page, context }) => {
  await withSettingsPage(page, {}, async ctx => {
    const fixture = ctx.fixture;

      const second = await context.newPage();
      await second.goto(chooseUrl(fixture.server.url));
      await second.locator("#projects-toggle").click();
      await second.locator("#recents li [data-role='open-recent']").first().click();
      await expect(second.locator("#project-message")).toHaveAttribute("data-result", "selected");
      await openSettings(second);

      // Tab A holds an unfinished edit; tab B saves the same key.
      const draft = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await draft.fill("777");
      const valueB = row(second, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await valueB.fill("800");
      await valueB.press("Enter");
      await expectRowSaved(second, "inactivityWarningSeconds");

      await expect(page.locator("#settings-notice")).toBeVisible();
      await expect(page.locator("#settings-notice")).toContainText("Settings changed in another tab");
      await expect(draft).toHaveValue("777");
      await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("This project: 800 seconds");

      // Use current is the explicit draft-discard action.
      await page.locator("[data-role='settings-notice-use-current']").click();
      await expect(draft).toHaveValue("800");
      await expect(page.locator("#settings-notice")).toBeHidden();
  });
});

test("a project override shields its view from a global settings change while another project updates live", async ({ page, context }) => {
  const fixture = await settingsServer();
  const one = await realpath(await tempDir("acp-project-"));
  const two = await realpath(await tempDir("acp-project-"));
  try {
    await page.goto(fixture.server.url);
    await selectProject(page, one);
    await openSettings(page);
    const second = await context.newPage();
    await second.goto(chooseUrl(fixture.server.url));
    await selectProject(second, two);
    await openSettings(second);

    // Project one takes an override; project two keeps inheriting.
    const valueOne = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
    await valueOne.fill("111");
    await valueOne.press("Enter");
    await expectRowSaved(page, "inactivityWarningSeconds");
    await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("This project: 111 seconds");

    // The global write from tab two updates only projects without an override.
    await chooseScope(second, "global");
    const valueTwo = row(second, "inactivityWarningSeconds").locator("[data-role='settings-value']");
    await valueTwo.fill("900");
    await valueTwo.press("Enter");
    await expectRowSaved(second, "inactivityWarningSeconds");
    await expect(second.locator("#settings-layers-inactivityWarningSeconds")).toContainText("Global: 900 seconds");
    await expect(row(second, "inactivityWarningSeconds").locator("[data-role='settings-effective']")).toHaveCount(0);

    // Tab one is shielded: still its project value and layer.
    await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']")).toHaveValue("111");
    await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("This project: 111 seconds");
  } finally {
    await fixture.server.dispose();
  }
});

test("settings.json and configuration.json survive a real server restart", async ({ page }) => {
  const stateDir = await tempDir("acp-settings-state-");
  const fixture = await settingsServer({ stateDir });
  const project = await realpath(await tempDir("acp-project-"));
  let projectId = "";
  try {
    await page.goto(fixture.server.url);
    projectId = await selectProject(page, project);
    await openSettings(page);
    await chooseScope(page, "global");
    const inactivity = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
    await inactivity.fill("0");
    await inactivity.press("Enter");
    await expectRowSaved(page, "inactivityWarningSeconds");
    await chooseScope(page, "project");
    await setValue(page, "autoApprovePermissions", "allowAll");
    await expectRowSaved(page, "autoApprovePermissions");
  } finally {
    await fixture.server.dispose();
  }

  const stored = await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath);
  expect(stored.settings.inactivityWarningSeconds).toBe(0);
  expect(stored.settings.autoApprovePermissions).toBeUndefined();

  const second = await startServerWith({ stateDir, env: { SCHALTPULT_CONFIG: fixture.configPath } });
  try {
    await page.goto(chooseUrl(second.url));
    await page.locator("#projects-toggle").click();
    await expect(page.locator(`#recents li[data-project-id="${projectId}"]`)).toHaveCount(1);
    await page.locator(`#recents li[data-project-id="${projectId}"] [data-role='open-recent']`).click();
    await expect(page.locator("#project-message")).toHaveAttribute("data-result", "selected");
    await openSettings(page);
    // The default scope is This project; the inherited global value names its layer.
    await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-effective']")).toHaveText("Effective: 0 seconds (disabled) (from Global)");
    await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("Global: 0 seconds (disabled)");
    await expect(row(page, "autoApprovePermissions").locator("[data-role='settings-effective']")).toHaveCount(0);
    await expect(page.locator("#settings-layers-autoApprovePermissions")).toContainText("This project: Allow all");
    await expect(row(page, "autoApprovePermissions").locator("[data-role='settings-value']")).toHaveValue("allowAll");
    const configuration = await readJson<{ records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
      join(stateDir, "configuration.json"),
    );
    expect(configuration.records.find(candidate => candidate.projectId === projectId)?.settings.autoApprovePermissions).toBe("allowAll");
  } finally {
    await second.dispose();
  }
});

test("a settings change after registration never settles the pending card, and both-on names the durable layer", async ({ page }) => {
  await withChatServer({}, async fixture => {
      await openChat(page, fixture.server.url, fixture.project);
      await typePrompt(page, "please permission");
      await expect(pendingCard(page)).toBeVisible();

      // The chat toggle and a durable setting both enable allow-all; the
      // pending card keeps its receipt-time Ask policy.
      await pendingCard(page).locator(".auto-approve input").check();
      await openSettings(page);
      await chooseScope(page, "global");
      await setValue(page, "autoApprovePermissions", "allowAll");
      await expectRowSaved(page, "autoApprovePermissions");
      await page.locator("#shell-drawer-close").click();
      await expect(pendingCard(page)).toBeVisible();
      expect((await fixture.markerLines()).filter(line => line.startsWith("permission-answer:"))).toEqual([]);

      // The earlier request is answered explicitly, never retroactively.
      await pendingCard(page).getByRole("button", { name: "Allow", exact: true }).click();
      await expect(page.locator("#app [data-role='row-md']", { hasText: "Permission: selected" })).toHaveCount(1);
      await expect.poll(async () => (await fixture.markerLines()).filter(line => line.startsWith("permission-answer:"))).toEqual(["permission-answer:selected"]);

      // The next request snapshots the durable layer; the chat toggle being on
      // does not hide the settings layer (both-on names the durable layer).
      await typePrompt(page, "please permission again");
      await expect(page.locator("#app [data-role='permission-card'] .auto-approval-source").filter({ hasText: "Settings (global)" })).toHaveCount(1);
      await expect.poll(async () => (await fixture.markerLines()).filter(line => line.startsWith("permission-answer:"))).toEqual([
        "permission-answer:selected",
        "permission-answer:selected",
      ]);
  });
});

test("Allow-all never answers an elicitation form", async ({ page }) => {
  await withChatServer({
    settings: { autoApprovePermissions: "allowAll" },
    scriptArgs: ["--port", "0", "--elicit", "form"],
  }, async fixture => {
      await openChat(page, fixture.server.url, fixture.project);
      await typePrompt(page, "please elicitation:");
      const card = page.locator("#app [data-role='elicitation-card']").filter({ hasText: "Agent asks" }).first();
      await expect(card).toBeVisible();
      await expect.poll(async () => (await fixture.markerLines()).filter(line => line.startsWith("elicitation-answer:"))).toEqual([]);

      // An explicit answer is required even with allow-all durable.
      await card.locator("input[data-field-name='note']").fill("release notes");
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await card.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect.poll(async () => (await fixture.markerLines()).some(line => line.startsWith("elicitation-answer:"))).toBe(true);
  });
});

test("two tabs of the same root chat mirror the temporary approval override", async ({ page }) => {
  await withChatServer({}, async fixture => {
      await page.goto(fixture.server.url);
      await selectProject(page, fixture.project);
      // Open the second tab before the chat exists: its sessionStorage cannot
      // restore a live chat, so the later same-directory select deterministically
      // re-presents the shared runtime.
      const second = await page.context().newPage();
      await second.goto(chooseUrl(fixture.server.url));
      await expect(second.locator("#app")).toHaveAttribute("data-state", "authorized");
      await expect(second.locator("#project-message")).toHaveCount(1);

      await openChat(page, fixture.server.url, fixture.project);
      await typePrompt(page, "please permission");
      await expect(pendingCard(page)).toBeVisible();

      // The tab either auto-restores the live chat or re-selects the same
      // directory; both converge on the same runtime.
      await joinLiveChat(second, fixture.project);
      const secondCard = second.locator("#app [data-role='permission-card']").filter({ hasText: "Smoke permission" }).first();
      await expect(secondCard).toBeVisible();

      // Either tab toggles; both mirror the aggregate-owned fact.
      await pendingCard(page).locator(".auto-approve input").check();
      await expect(secondCard.locator(".auto-approve input")).toBeChecked();
      await secondCard.locator(".auto-approve input").uncheck();
      await expect(pendingCard(page).locator(".auto-approve input")).not.toBeChecked();

      // The override is memory-only: neither persisted document carries it.
      expect(await readJson(fixture.settingsPath).catch(() => undefined)).toBeUndefined();
      const configuration = await readJson<{ records: Array<{ settings?: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      ).catch(() => ({ records: [] }));
      expect(configuration.records.every(record => record.settings?.autoApprovePermissions === undefined)).toBe(true);
  });
});

test("the root-chat override is inherited by a child session's permission request", async ({ page }) => {
  await withChatServer({}, async fixture => {
      await openChat(page, fixture.server.url, fixture.project);
      await typePrompt(page, "please permission");
      await expect(pendingCard(page)).toBeVisible();
      // Enable the root override, then settle the receipt-time card explicitly.
      await pendingCard(page).locator(".auto-approve input").check();
      await pendingCard(page).getByRole("button", { name: "Allow", exact: true }).click();
      await expect(page.locator("#app [data-role='row-md']", { hasText: "Permission: selected" })).toHaveCount(1);

      // A real child-session permission is auto-approved by the root's override.
      await typePrompt(page, "child-permission");
      await expect.poll(async () => (await fixture.markerLines()).filter(line => line.startsWith("child-permission-answer:"))).toEqual([
        "child-permission-answer:selected",
      ]);
  });
});

test("removing a project override restores global inheritance and never writes 0", async ({ page }) => {
  await withSettingsPage(page, { settings: { inactivityWarningSeconds: 60 } }, async ctx => {
    const fixture = ctx.fixture;
    const projectId = ctx.projectId;

      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-effective']")).toHaveText("Effective: 60 seconds (from Global)");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-row-reset']")).toHaveCount(0);

      const inactivity = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await inactivity.fill("120");
      await inactivity.press("Enter");
      await expectRowSaved(page, "inactivityWarningSeconds");
      await expect(page.locator("#settings-layers-inactivityWarningSeconds")).toContainText("This project: 120 seconds");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-effective']")).toHaveCount(0);

      let configuration = await readJson<{ records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      );
      expect(configuration.records.find(candidate => candidate.projectId === projectId)?.settings.inactivityWarningSeconds).toBe(120);

      // The stored project entry is removed; the view falls back to global 60.
      await row(page, "inactivityWarningSeconds").locator("[data-role='settings-row-reset']").click();
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "removed");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-effective']")).toHaveText("Effective: 60 seconds (from Global)");
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-row-reset']")).toHaveCount(0);

      configuration = await readJson<{ records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      );
      expect(configuration.records.find(candidate => candidate.projectId === projectId)?.settings.inactivityWarningSeconds).toBeUndefined();
      // Removal must not write 0 into the global document either.
      const global = await readJson<{ settings: Record<string, unknown> }>(fixture.settingsPath);
      expect(global.settings.inactivityWarningSeconds).toBe(60);
  });
});

test("saving one key preserves a dirty draft in the other key", async ({ page }) => {
  await withSettingsPage(page, { settings: { inactivityWarningSeconds: 60, autoApprovePermissions: "ask" } }, async ctx => {
    const fixture = ctx.fixture;
    const project = ctx.project;

      const inactivity = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await inactivity.fill("777");
      // Save autoApprove through its change event without moving focus: a real
      // focus move would commit the inactivity draft on blur, by design.
      await row(page, "autoApprovePermissions").locator("[data-role='settings-value']").evaluate((select) => {
        (select as HTMLSelectElement).value = "allowAll";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await expectRowSaved(page, "autoApprovePermissions");

      // The save's follow-up read must not overwrite the untouched inactivity draft.
      await expect(inactivity).toHaveValue("777");
      await expect(page.locator("#settings-layers-autoApprovePermissions")).toContainText("This project: Allow all");

      const configuration = await readJson<{ records: Array<{ projectId: string; settings: Record<string, unknown> }> }>(
        join(fixture.server.stateDir, "configuration.json"),
      );
      expect(configuration.records.find(record => record.projectId === project)?.settings.inactivityWarningSeconds).toBeUndefined();
  });
});

test("log level is a global-only four-option select that defaults to info", async ({ page }) => {
  await withSettingsPage(page, {}, async () => {

      const logLevelRow = row(page, "logLevel");
      // The row remains visible as a global setting in project context.
      await expect(logLevelRow).toBeVisible();
      await expect(logLevelRow.locator("[data-role='settings-effective']")).toHaveCount(0);
      await expect(page.locator("#settings-layers-logLevel")).toContainText("Default: Info (shipped)");

      const value = logLevelRow.locator("select[data-role='settings-value']");
      await expect(value).toHaveValue("");
      expect(await value.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
        .toEqual(["", "error", "warn", "info", "debug"]);
      await expect(value.locator("option:checked")).toHaveText("Not set, inherits Info");

      // One top scope switch; the per-row scope select and Save button are gone.
      await expect(scopeSwitch(page).getByRole("radio", { name: "This project", exact: true })).toHaveAttribute("aria-checked", "true");
      await expect(logLevelRow.locator("[data-role='settings-scope']")).toHaveCount(0);
      await expect(logLevelRow.locator("[data-role='settings-save']")).toHaveCount(0);
      // No stored value at the active (global) scope → no Reset.
      await expect(logLevelRow.locator("[data-role='settings-row-reset']")).toHaveCount(0);
  });
});

test("saving a global log level persists and applies, and removing it restores the info default", async ({ page }) => {
  const stateDir = await tempDir("acp-settings-log-state-");
  const fixture = await settingsServer({ stateDir });
  const project = await realpath(await tempDir("acp-project-"));
  let second: Awaited<ReturnType<typeof startServerWith>> | undefined;
  try {
    await page.goto(fixture.server.url);
    const projectId = await selectProject(page, project);
    await openSettings(page);

    // Saved from project context it stays global and never writes a project layer.
    await setValue(page, "logLevel", "debug");
    await expectRowSaved(page, "logLevel");
    await expect(page.locator("#settings-layers-logLevel")).toContainText("Global: Debug");
    await expect(row(page, "logLevel").locator("[data-role='settings-effective']")).toHaveCount(0);
    await expect(row(page, "logLevel").locator("select[data-role='settings-value']")).toHaveValue("debug");
    const stored = await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath);
    expect(stored.settings.logLevel).toBe("debug");
    await expect.poll(() => fixture.server.stderr().some(line => /\[info\] log level set to debug$/.test(line))).toBe(true);
    const configuration = await readJson<{ records: Array<{ projectId: string; settings?: Record<string, unknown> }> }>(
      join(stateDir, "configuration.json"),
    ).catch(() => undefined);
    expect(configuration?.records.find(record => record.projectId === projectId)?.settings?.logLevel).toBeUndefined();

    // Restart: the saved level applies after load with no level-change line.
    await fixture.server.dispose();
    second = await startServerWith({ stateDir, env: { SCHALTPULT_CONFIG: fixture.configPath } });
    await page.goto(chooseUrl(second.url));
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
    await selectProject(page, project);
    await expect(page.locator("#app")).toHaveAttribute("data-project", projectId);
    await openSettings(page);
    await expect(page.locator("#settings-layers-logLevel")).toContainText("Global: Debug");
    await expect(row(page, "logLevel").locator("select[data-role='settings-value']")).toHaveValue("debug");
    expect(second.stderr().some(line => line.includes("log level set to"))).toBe(false);

    // Removing the stored global value returns to the shipped info default.
    await row(page, "logLevel").locator("[data-role='settings-row-reset']").click();
    await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "removed");
    await expect(page.locator("#settings-layers-logLevel")).toContainText("Default: Info (shipped)");
    await expect(page.locator("#settings-layers-logLevel")).toContainText("Global: not set");
    await expect(row(page, "logLevel").locator("[data-role='settings-effective']")).toHaveCount(0);
    await expect(row(page, "logLevel").locator("select[data-role='settings-value'] option:checked")).toHaveText("Not set, inherits Info");
    await expect.poll(() => second!.stderr().some(line => /\[info\] log level set to info$/.test(line))).toBe(true);
    const afterRemove = await readJson<{ version: number; settings: Record<string, unknown> }>(fixture.settingsPath);
    expect(afterRemove.settings.logLevel).toBeUndefined();
  } finally {
    await second?.dispose();
    await fixture.server.dispose();
  }
});

test("a settings select keeps focus on the same key control after the save refresh", async ({ page }) => {
  await withSettingsPage(page, {}, async () => {

      const select = row(page, "busySendMode").locator("[data-role='settings-value']");
      await expect(select).toBeVisible();
      await select.focus();
      await select.selectOption("sendNow");
      await expect(page.locator("#settings-status")).toHaveAttribute("data-result", "saved", { timeout: 10_000 });
      // Wait for the facts read that re-renders the rows.
      await expect(page.locator("#settings-layers-busySendMode")).toContainText("This project: Send now");
      await expect(row(page, "busySendMode").locator("[data-role='settings-row-reset']")).toBeVisible();

      const active = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null;
        return {
          role: a?.dataset.role ?? null,
          key: a?.closest("li[data-key]")?.getAttribute("data-key") ?? null,
          connected: a?.isConnected ?? false,
        };
      });
      expect(active).toEqual({ role: "settings-value", key: "busySendMode", connected: true });
  });
});

test("a broadcast refresh keeps focus, caret and draft of a focused number input", async ({ page, context }) => {
  await withSettingsPage(page, {}, async ctx => {
    const fixture = ctx.fixture;
    const project = ctx.project;

      const draft = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await draft.focus();
      await draft.fill("777");
      await draft.evaluate(el => (el as HTMLInputElement).setSelectionRange(1, 3));

      const second = await context.newPage();
      await second.goto(chooseUrl(fixture.server.url));
      await selectProject(second, project);
      await openSettings(second);
      const valueB = row(second, "inactivityWarningSeconds").locator("[data-role='settings-value']");
      await valueB.fill("800");
      await valueB.press("Enter");
      await expectRowSaved(second, "inactivityWarningSeconds");

      await expect(page.locator("#settings-notice")).toBeVisible();
      await expect(row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']")).toHaveValue("777");
      const active = await page.evaluate(() => {
        const a = document.activeElement as HTMLInputElement | null;
        return {
          tag: a?.tagName ?? null,
          role: a?.dataset.role ?? null,
          key: a?.closest("li[data-key]")?.getAttribute("data-key") ?? null,
          selectionStart: a?.selectionStart ?? null,
          selectionEnd: a?.selectionEnd ?? null,
        };
      });
      expect(active).toEqual({
        tag: "INPUT",
        role: "settings-value",
        key: "inactivityWarningSeconds",
        selectionStart: 1,
        selectionEnd: 3,
      });
  });
});

// The settings panel's own content checklist, asserted once instead of from
// every scenario's prologue.
test("the settings view renders one panel with the six rows, its sections and no agent-management section", async ({ page }) => {
  await withSettingsPage(page, {}, async () => {
    await expect(page.locator("#settings-permissions")).toBeVisible();
    await expect(page.locator("#settings-conversation")).toBeVisible();
    await expect(page.locator("#settings-logging")).toBeVisible();
    await expect(page.locator("#settings-logging-heading")).toHaveText("Logging");
    await expect(page.locator("#settings-logging .settings-hint")).toContainText("server log");
    await expect(page.locator("#settings-logging .settings-hint")).toContainText("diagnostics drawer");
    await expect(page.locator("#appearance-panel")).toBeVisible();
    await expect(page.locator("#settings-agent-management")).toHaveCount(0);
    await expect(page.locator("#settings-agents")).toHaveCount(0);
  });
});

test("the inactivity warning placeholder is readable in full at 1280 and 390 px in every density", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await withSettingsPage(page, {}, async () => {
    const input = row(page, "inactivityWarningSeconds").locator("[data-role='settings-value']");
    await expect(input).toHaveAttribute("placeholder", "Not set, inherits 300 seconds");
    for (const [width, height] of [[1280, 800], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      for (const density of ["extra-dense", "dense", "compact", "comfortable"] as const) {
        await page.evaluate(value => { document.getElementById("app")!.dataset.density = value; }, density);
        const fit = await input.evaluate(el => {
          const field = el as HTMLInputElement;
          const style = getComputedStyle(field);
          const probe = document.createElement("span");
          probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${style.font};letter-spacing:${style.letterSpacing}`;
          probe.textContent = field.placeholder;
          document.body.append(probe);
          const textWidth = probe.getBoundingClientRect().width;
          probe.remove();
          const available = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return { textWidth, available, placeholder: field.placeholder };
        });
        expect(fit.placeholder).toBe("Not set, inherits 300 seconds");
        expect(fit.textWidth, `${width}px ${density}: placeholder width`).toBeLessThanOrEqual(fit.available + 0.01);
      }
    }
  });
});
