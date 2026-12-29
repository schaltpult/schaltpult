// 42-03: raw JSON editing on the management surface against the real server
// and real Chromium: protocol values, refusal tables, renaming and draft
// retention.

import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { test } from "./support/serverHarness";
import { openEditor, openManagement, row, saved } from "./support/configurationPage";

test("raw JSON applies a protocol value and refuses an unknown one", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await openEditor(page, "globalagent");

    await page.locator("#configuration-raw-toggle").click();
    await page.locator("#configuration-raw").fill(JSON.stringify({
      name: "globalagent",
      command: "/bin/global",
      args: ["--g"],
      protocol: "v2",
    }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-status")).toHaveAttribute("data-result", "applied");
    await expect(page.locator("#configuration-protocol")).toHaveValue("v2");
    await page.locator("#configuration-save").click();
    await saved(page);
    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { protocol?: string }>;
    expect(stored.globalagent.protocol).toBe("v2");

    await openEditor(page, "globalagent");
    await page.locator("#configuration-raw-toggle").click();
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/global", protocol: "v3" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toContainText("Protocol must be");
    const unchanged = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { protocol?: string }>;
    expect(unchanged.globalagent.protocol).toBe("v2");
  } finally {
    await fixture.dispose();
  }
});

test("raw JSON refuses a wrong-typed field instead of defaulting it", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await openEditor(page, "globalagent");

    await page.locator("#configuration-raw-toggle").click();
    const wrongTyped: Array<{ fields: Record<string, unknown>; refusal: string }> = [
      // A string where the argv belongs is never dropped to an empty argv.
      { fields: { args: "--verbose" }, refusal: "Arguments must be an array of strings" },
      // A string where the env map belongs is never dropped to an empty env.
      { fields: { env: "TOKEN=1" }, refusal: "Environment must be a key/value map" },
      // null is a value, not "absent".
      { fields: { displayName: null }, refusal: "Display name must be a string" },
    ];
    for (const entry of wrongTyped) {
      await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw", ...entry.fields }));
      await page.locator("#configuration-raw-apply").click();
      await expect(page.locator("#configuration-raw-refusal")).toContainText(entry.refusal);
      await expect(page.locator("#configuration-status")).not.toHaveAttribute("data-result", "applied");
      await expect(page.locator("#configuration-command")).toHaveValue("/bin/global");
    }

    // Neither the structured form nor the stored file moved.
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/global");
    await expect(page.locator("#configuration-status")).not.toHaveAttribute("data-result", "applied");
    const unchanged = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { args: string[]; env: Record<string, string> }>;
    expect(unchanged.globalagent.args).toEqual(["--g"]);
    expect(unchanged.globalagent.env).toEqual({ GLOBAL_KEY: "old" });
  } finally {
    await fixture.dispose();
  }
});

test("raw JSON cannot rename the definition being edited", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await openEditor(page, "globalagent");

    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toHaveValue(/"name": "globalagent"/);
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "otheragent", command: "/bin/raw" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-raw-refusal")).toContainText('Name cannot change while editing "globalagent"');
    await expect(page.locator("#configuration-name")).toHaveValue("globalagent");
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/global");

    // The same name applies as before.
    await page.locator("#configuration-raw").fill(JSON.stringify({ name: "globalagent", command: "/bin/raw" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/raw");
    // So does an absent one: the edited definition keeps its name.
    await page.locator("#configuration-raw-toggle").click();
    await page.locator("#configuration-raw").fill(JSON.stringify({ command: "/bin/raw-again" }));
    await page.locator("#configuration-raw-apply").click();
    await expect(page.locator("#configuration-command")).toHaveValue("/bin/raw-again");
    await expect(page.locator("#configuration-name")).toHaveValue("globalagent");
    await page.locator("#configuration-save").click();
    await saved(page);

    const stored = JSON.parse(await readFile(fixture.configPath, "utf8")) as Record<string, { command: string }>;
    expect(stored.globalagent.command).toBe("/bin/raw-again");
    expect(stored.otheragent).toBeUndefined();
  } finally {
    await fixture.dispose();
  }
});

test("the row's Raw JSON button opens the editor on the raw view; a reopen keeps the typed text", async ({ page }) => {
  const fixture = await openManagement(page);
  try {
    await expect(row(page, "globalagent")).toHaveCount(1);

    await row(page, "globalagent").locator("[data-role='configuration-edit-raw']").click();
    await expect(page.locator("#configuration-form")).toBeVisible();
    await expect(page.locator("#configuration-name")).toHaveValue("globalagent");
    await expect(page.locator("#configuration-raw")).toBeVisible();
    await expect(page.locator("#configuration-raw")).toHaveValue(/"command": "\/bin\/global"/);
    await expect(page.locator("#configuration-raw-toggle")).toHaveText("Hide raw JSON");
    await expect(page.locator("#configuration-raw-toggle")).toHaveAttribute("aria-expanded", "true");

    // Hide and reopen: the typed text survives the round trip.
    await page.locator("#configuration-raw").fill('{"name":"globalagent","command":"/bin/typed"}');
    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toBeHidden();
    await expect(page.locator("#configuration-raw-toggle")).toHaveText("Edit as raw JSON");
    await expect(page.locator("#configuration-raw-toggle")).toHaveAttribute("aria-expanded", "false");
    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toHaveValue('{"name":"globalagent","command":"/bin/typed"}');

    // A new draft never inherits the previous draft's text.
    await page.locator("#configuration-cancel").click();
    await openEditor(page, "globalagent");
    await page.locator("#configuration-raw-toggle").click();
    await expect(page.locator("#configuration-raw")).toHaveValue(/"command": "\/bin\/global"/);
  } finally {
    await fixture.dispose();
  }
});
