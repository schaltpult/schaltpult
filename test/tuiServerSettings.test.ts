// Server settings in the terminal client: one page for the shared settings,
// the scope switch, saving and removing with the stored revision, invalid
// input, and a change made by another client.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerFrame, ServerFrameOf } from "../src/wire/standaloneFrames.js";
import type { ClientCommand } from "../src/wire/clientCommands.js";
import type { SettingsFacts, SettingsValueFacts } from "../src/client/settingsEdits.js";
import { SETTINGS_KEYS, type SettingsKey } from "../src/domain/settingsCatalog.js";
import { SETTINGS_META, SETTINGS_ORDER } from "../src/presentation/settingsView.js";
import { createServerSettings } from "../src/tui/serverSettings.js";
import { serverSettingsPage } from "../src/tui/serverSettingsPage.js";
import { createTheme } from "../src/tui/theme.js";
import type { PromptRow } from "../src/tui/views/promptPanel.js";
import { filterMenu, openTui, pastGuard, startTuiServer, type RunningTui, type TuiServer, disposeTui } from "./support/tuiHarness.js";
import { tuiClientStub } from "./support/tuiStubs.js";
import { delay } from "./support/ticks.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

type Management = Extract<ServerFrame, { t: "settings/management" }>;

async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function storedSetting(file: Record<string, unknown> | undefined, key: string, projectId?: string): unknown {
  if (file === undefined) return undefined;
  if (projectId !== undefined) {
    const records = (file.records as { projectId: string; settings?: Record<string, unknown> }[] | undefined) ?? [];
    return records.find(record => record.projectId === projectId)?.settings?.[key];
  }
  return (file.settings as Record<string, unknown> | undefined)?.[key];
}

describe("terminal client: server settings", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function open(): Promise<VirtualTerminal> {
    server = await startTuiServer();
    tui = await openTui(server, { rows: 34 });
    return tui.terminal;
  }

  async function settings(terminal: VirtualTerminal): Promise<void> {
    await filterMenu(terminal, "Server settings");
    await terminal.waitForText("Send while busy:");
  }

  async function browserRead(): Promise<Management> {
    const from = server.browser.frames.length;
    server.browser.send({ command: "settings/read", projectId: server.projectId });
    return await server.browser.waitFor(
      frame => frame.t === "settings/management",
      "settings management",
      from,
    ) as unknown as Management;
  }

  async function browserSave(key: string, scope: "global" | "project", value: unknown): Promise<void> {
    const read = await browserRead();
    const layers = (read.settings as unknown as Record<string, { layers: Record<string, { revision: string } | undefined> }>)[key]!.layers;
    const expectedRevision = layers[scope]?.revision ?? null;
    const from = server.browser.frames.length;
    server.browser.send({ command: "settings/save", projectId: server.projectId, scope, key, value, expectedRevision });
    await server.browser.waitFor(frame => frame.t === "settings/saved" && frame.key === key, `saved ${key}`, from);
  }

  const projectConfig = (): Promise<Record<string, unknown> | undefined> =>
    readJson(join(server.runtime.stateDir, "configuration.json"));
  const globalSettings = (): Promise<Record<string, unknown> | undefined> =>
    readJson(join(server.runtime.root, "settings.json"));

  it("lists every setting with its effective value and layer, and switches the scope", async () => {
    const terminal = await open();
    await settings(terminal);
    const page = await terminal.text();
    for (const key of SETTINGS_ORDER) {
      const expected = `${SETTINGS_META[key].label}: Not set, inherits ${SETTINGS_META[key].format(SETTINGS_META[key].default)}`;
      assert.ok(page.includes(expected), `missing row: ${expected}\n${page}`);
    }
    assert.equal(page.match(/Effective: /g)?.length, SETTINGS_ORDER.length, "one effective line per setting");
    const positions = SETTINGS_ORDER.map(key => page.indexOf(`${SETTINGS_META[key].label}:`));
    assert.ok(
      positions.every((position, index) => position >= 0 && (index === 0 || position > positions[index - 1]!)),
      "rows follow the shared order",
    );
    assert.match(page, /Scope\s+This project/);
    assert.match(page, /Effective: Info \(from Default\) · global only/);

    // The switch changes the scope a row writes to.
    await terminal.click("Scope");
    await terminal.waitForText(/Scope\s+Global/);
    await terminal.waitForNoText("global only");

    // Another client's change arrives live and names its layer.
    await browserSave("busySendMode", "global", "sendNow");
    await terminal.waitForText("Send while busy: Send now");
    await terminal.waitForText("Effective: Send now (from Global)");

    // A project override wins for this project while the global scope still shows its own value.
    await browserSave("busySendMode", "project", "queue");
    await terminal.waitForText("Send while busy: Send now");
    await terminal.waitForText("Effective: Queue (from This project)");
    await terminal.click("Scope");
    await terminal.waitForText(/Scope\s+This project/);
    await terminal.waitForText("Send while busy: Queue");
    await terminal.waitForText("Effective: Queue (from This project)");
  });

  it("changes a setting through settings/save in the selected scope and removes the stored value", async () => {
    const terminal = await open();
    await settings(terminal);

    // Project scope: the default when a project is open.
    await terminal.click("Send while busy:");
    await terminal.waitForText("○ Send now");
    await terminal.click("○ Send now");
    await terminal.waitForText("Saved Send while busy.");
    assert.equal(storedSetting(await projectConfig(), "busySendMode", server.projectId), "sendNow");
    assert.equal(storedSetting(await globalSettings(), "busySendMode"), undefined);

    terminal.press(KEYS.escape);
    await terminal.waitForText("Send while busy: Send now");
    await terminal.waitForText("Effective: Send now (from This project)");

    // Remove the project override: the inherited default wins again.
    await terminal.click("Send while busy:");
    await terminal.waitForText("Remove stored value from This project");
    await terminal.click("Remove stored value from This project");
    await terminal.waitForText("Removed the Send while busy value.");
    await terminal.waitForText("Not set, inherits Queue");
    assert.equal(storedSetting(await projectConfig(), "busySendMode", server.projectId), undefined);
    terminal.press(KEYS.escape);

    // Global scope writes settings.json.
    await terminal.click("Scope");
    await terminal.waitForText(/Scope\s+Global/);
    await terminal.click("Permission approval:");
    await terminal.waitForText("○ Allow all");
    await terminal.click("○ Allow all");
    await terminal.waitForText("Saved Permission approval.");
    assert.equal(storedSetting(await globalSettings(), "autoApprovePermissions"), "allowAll");
    assert.equal(storedSetting(await projectConfig(), "autoApprovePermissions", server.projectId), undefined);

    // Log level is global only; its stored value can be removed again.
    terminal.press(KEYS.escape);
    await terminal.click("Scope");
    await terminal.waitForText(/Scope\s+This project/);
    await terminal.click("Log level:");
    await terminal.waitForText("This setting is global only.");
    await terminal.click("○ Debug");
    await terminal.waitForText("Saved Log level.");
    assert.equal(storedSetting(await globalSettings(), "logLevel"), "debug");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Log level: Debug");
    await terminal.click("Log level:");
    await terminal.click("Remove stored value from Global");
    await terminal.waitForText("Removed the Log level value.");
    await terminal.waitForText("inherits Info.");
    assert.equal(storedSetting(await globalSettings(), "logLevel"), undefined);
  });

  it("shows an invalid inactivity value in the dialog, and Cancel drops it", async () => {
    const terminal = await open();
    await settings(terminal);
    await terminal.click("Inactivity warning:");
    await terminal.waitForText("Change value…");
    await terminal.click("Change value…");
    await terminal.waitForText("Value");
    await pastGuard();
    terminal.type("abc");
    await terminal.waitForText("abc");
    await terminal.click("Save");
    await terminal.waitForText("whole number between 0 and 86400");
    await terminal.waitForText("abc");
    assert.equal(await projectConfig(), undefined, "invalid input sends nothing");

    // Cancel drops the typed text: the page shows the inherited value again, nothing is "not saved".
    await terminal.click("Cancel");
    await terminal.waitForText("This project: Not");
    await terminal.waitForText("inherits 300 seconds");
    await terminal.waitForNoText("abc");
    await terminal.waitForNoText("not saved");
    assert.equal(await projectConfig(), undefined);

    // Reopening starts from the stored (here inherited) value, and 0 saves as disabled.
    await terminal.click("Change value…");
    await terminal.waitForText("Value");
    await terminal.waitForNoText("abc");
    await pastGuard();
    terminal.type("0");
    await terminal.waitForText(/\[0\s*\]/);
    await terminal.click("Save");
    await terminal.waitForText("Saved Inactivity warning.");
    await terminal.waitForText("0 seconds (disabled)");
    assert.equal(storedSetting(await projectConfig(), "inactivityWarningSeconds", server.projectId), 0);
  });

  it("Cancel and Escape drop typed dialog text, even after a broadcast, and leave no notice", async () => {
    const terminal = await open();
    await browserSave("inactivityWarningSeconds", "project", 400);
    await settings(terminal);
    await terminal.click("Inactivity warning:");
    await terminal.waitForText("This project: 400");
    await terminal.click("Change value…");
    await terminal.waitForText(/\[400\s*\]/);
    await pastGuard();
    for (let index = 0; index < 3; index++) terminal.press("\x7f");
    terminal.type("500");
    await terminal.waitForText(/\[500\s*\]/);

    await browserSave("inactivityWarningSeconds", "project", 600);
    await terminal.click("Cancel");
    await terminal.waitForText("This project: 600");
    await terminal.waitForNoText("500");
    await terminal.waitForNoText("not saved");
    await terminal.waitForNoText("Settings changed in another client. Your edits are kept.");
    assert.equal(storedSetting(await projectConfig(), "inactivityWarningSeconds", server.projectId), 600);

    // Escape is the same as Cancel.
    await terminal.click("Change value…");
    await terminal.waitForText(/\[600\s*\]/);
    await pastGuard();
    for (let index = 0; index < 3; index++) terminal.press("\x7f");
    terminal.type("700");
    await terminal.waitForText(/\[700\s*\]/);
    terminal.press(KEYS.escape);
    await terminal.waitForText("This project: 600");
    await terminal.waitForNoText("700");
    await terminal.waitForNoText("not saved");
    await terminal.waitForNoText("Settings changed in another client. Your edits are kept.");
    assert.equal(storedSetting(await projectConfig(), "inactivityWarningSeconds", server.projectId), 600);
  });

  it("writes nothing when saving the unchanged dialog value after a broadcast", async () => {
    const terminal = await open();
    await browserSave("inactivityWarningSeconds", "project", 400);
    await settings(terminal);
    await terminal.click("Inactivity warning:");
    await terminal.waitForText("This project: 400");
    await terminal.click("Change value…");
    await terminal.waitForText(/\[400\s*\]/);
    await pastGuard();

    await browserSave("inactivityWarningSeconds", "project", 600);
    await terminal.click("Save");
    await terminal.waitForText("This project: 600");
    await terminal.waitForNoText("changed in another client");
    assert.equal(storedSetting(await projectConfig(), "inactivityWarningSeconds", server.projectId), 600);
  });

  it("reports a change by another client and applies mine only after the conflict is shown", async () => {
    const terminal = await open();
    await browserSave("inactivityWarningSeconds", "project", 400);
    await settings(terminal);
    await terminal.click("Inactivity warning:");
    await terminal.waitForText("This project: 400");

    await terminal.click("Change value…");
    await terminal.waitForText(/\[400\s*\]/);
    await pastGuard();
    for (let index = 0; index < 3; index++) terminal.press("\x7f");
    terminal.type("500");
    await terminal.waitForText(/\[500\s*\]/);

    // Another client changes the value while the dialog is open; the dialog keeps my text.
    await browserSave("inactivityWarningSeconds", "project", 600);
    await terminal.click("Save");
    await terminal.waitForText("Not saved — the setting changed in another client.");
    await terminal.waitForText("This setting changed in another client. Nothing was written.");
    await terminal.waitForText("Current in This project: 600");
    const before = await projectConfig();
    assert.equal(storedSetting(before, "inactivityWarningSeconds", server.projectId), 600, "the other change is not overwritten");

    await terminal.click("Apply mine with current revision");
    await terminal.waitForText("Saved Inactivity warning.");
    assert.equal(storedSetting(await projectConfig(), "inactivityWarningSeconds", server.projectId), 500);
  });

  it("uses the other client's value on Use current without writing it again", async () => {
    const terminal = await open();
    await browserSave("inactivityWarningSeconds", "project", 400);
    await settings(terminal);
    await terminal.click("Inactivity warning:");
    await terminal.waitForText("This project: 400");
    await terminal.click("Change value…");
    await terminal.waitForText(/\[400\s*\]/);
    await pastGuard();
    for (let index = 0; index < 3; index++) terminal.press("\x7f");
    terminal.type("800");
    await terminal.waitForText(/\[800\s*\]/);

    // Another client changes it while the dialog is open; saving from the dialog is a stale conflict.
    await browserSave("inactivityWarningSeconds", "project", 900);
    await terminal.click("Save");
    await terminal.waitForText("Not saved — the setting changed in another client.");
    await terminal.waitForText("This setting changed in another client. Nothing was written.");
    await terminal.waitForText("Current in This project: 900");

    const client = server.browser;
    const from = client.frames.length;
    await terminal.click("Use current");
    await terminal.waitForText("Using the current value.");
    await terminal.waitForText("This project: 900");
    await client.assertNoFrame(from, frame => frame.t === "settings/save", "Use current writes nothing", server.projectId);
    assert.equal(storedSetting(await projectConfig(), "inactivityWarningSeconds", server.projectId), 900);
  });

  it("does not overwrite a change made while the connection was lost with the dialog open", async () => {
    const terminal = await open();
    await browserSave("inactivityWarningSeconds", "project", 400);
    await settings(terminal);
    await terminal.click("Inactivity warning:");
    await terminal.waitForText("This project: 400");
    await terminal.click("Change value…");
    await terminal.waitForText(/\[400\s*\]/);
    await pastGuard();
    for (let index = 0; index < 3; index++) terminal.press("\x7f");
    terminal.type("500");
    await terminal.waitForText(/\[500\s*\]/);

    server.dropConnections();
    await terminal.waitForText("\nReconnecting |");
    await browserSave("inactivityWarningSeconds", "project", 600);
    await terminal.waitForText("\nConnected |");
    await delay(200); // the reconnect read reaches the client while the dialog is still open
    await terminal.click("Save");
    await terminal.waitForText("Not saved — the setting changed in another client.");
    await terminal.waitForText("This setting changed in another client. Nothing was written.");
    await terminal.waitForText("Current in This project: 600");
    assert.equal(storedSetting(await projectConfig(), "inactivityWarningSeconds", server.projectId), 600);
  });

  it("says on the Saved messages and Unsent messages pages that they can contain secrets", async () => {
    const terminal = await open();
    await settings(terminal);
    await terminal.click("Saved messages:");
    await terminal.waitForText("Saved messages can contain secrets.");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Unsent messages:");
    await terminal.click("Unsent messages:");
    await terminal.waitForText("Saved drafts and queued messages can contain secrets.");
  });
});

describe("terminal server settings page: dropping a kept draft", () => {
  function facts(): SettingsFacts {
    const settings = Object.fromEntries(SETTINGS_KEYS.map(key => {
      const base: SettingsValueFacts = { value: SETTINGS_META[key].default, scope: "default", entryRevision: null, layers: {} };
      return [key, base];
    })) as Record<SettingsKey, SettingsValueFacts>;
    return { revision: "rev-1", settings };
  }

  it("offers Discard unsaved value after a refusal that is no conflict", () => {
    const posted: ClientCommand[] = [];
    const settings = createServerSettings({
      post: message => { posted.push(message); return true; },
      live: () => true,
      projectId: () => "p1",
      tell: () => {},
      changed: () => {},
    });
    const client = tuiClientStub({ serverSettings: settings });
    const page = serverSettingsPage(client, createTheme({}), { back: () => {} });
    settings.frames.get("settings/management")!.handle({
      t: "settings/management", projectId: "p1", revision: "rev-1", settings: facts().settings,
    } as unknown as ServerFrameOf<"settings/management">);
    const detail = page.entries().find(entry => entry.id === "setting:inactivityWarningSeconds")!.open!();
    const dialog = detail.entries().find(entry => entry.id === "change")!.ask!()();
    const input = dialog.rows.find(row => row.kind === "input") as Extract<PromptRow, { kind: "input" }>;
    input.set("700");
    (dialog.rows.find(row => row.kind === "choice" && row.label === "Save") as Extract<PromptRow, { kind: "choice" }>).run();
    assert.equal(posted.at(-1)?.command, "settings/save");
    settings.frames.get("settings/rejected")!.handle({
      t: "settings/rejected", operation: "save", scope: "project", key: "inactivityWarningSeconds",
      reason: "write-failed", entryRevision: null, revision: "rev-1", current: null,
    } as ServerFrameOf<"settings/rejected">);
    assert.equal(settings.edit("inactivityWarningSeconds", "project")?.state, "kept");
    const discard = detail.entries().find(entry => entry.id === "discard-draft");
    assert.ok(discard, "a page without a conflict offers to discard the kept draft");
    discard.run!();
    assert.equal(settings.edit("inactivityWarningSeconds", "project")?.state, "clean");
    assert.equal(settings.edit("inactivityWarningSeconds", "project")?.value, "");
    assert.equal(detail.entries().some(entry => entry.id === "discard-draft"), false);
  });
});
