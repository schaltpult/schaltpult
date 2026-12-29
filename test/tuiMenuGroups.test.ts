// The grouped menu of the terminal client, its filter across pages, and the flat switch.

import assert from "node:assert/strict";
import { joinTui, openTui, startChatFromMenu, startTuiServer, type RunningTui, type TuiServer, MENU_FILTER, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

describe("terminal client: menu groups", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function open(options: Parameters<typeof joinTui>[1] = {}, agentEnv: Record<string, string> = {}): Promise<VirtualTerminal> {
    server = await startTuiServer(undefined, agentEnv);
    tui = await openTui(server, { rows: 30, ...options });
    return tui.terminal;
  }

  async function start(terminal: VirtualTerminal, agent: "Scripted" | "Smoke"): Promise<void> {
    await startChatFromMenu(terminal, agent, { consent: "click" });
  }

  it("groups the menu, finds items in every group and picks a value in a chooser", async () => {
    const terminal = await open({}, { SMOKE_OPTIONS: "1" });
    await start(terminal, "Smoke");
    terminal.type("hello");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Smoke stream 2.");
    terminal.press(KEYS.f5);
    await terminal.waitForText("Server & agent setup");
    const root = await terminal.text();
    for (const group of ["This chat", "Write & read", "Project", "Display"]) assert.match(root, new RegExp(group));
    assert.match(root, /Rename this chat…/); // the first group is open beside the list
    assert.doesNotMatch(root, /Reset settings and state/);
    // A value inside the options chooser is three levels down.
    terminal.type("model three");
    await terminal.waitForText("Filter: model three");
    await terminal.waitForText("This chat › Session options… › Model › Model Three");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Model: Model Three ▴");
    await terminal.waitForNoText(MENU_FILTER);
    // An entry of another group opens its panel directly from the filter.
    terminal.press(KEYS.f5);
    terminal.type("saved prompts");
    await terminal.waitForText("Write & read › Saved prompts…");
    terminal.press(KEYS.enter);
    await terminal.waitForText("No prompt is saved yet");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Server & agent setup");
  });

  it("shows the groups and entries side by side and moves between the panes", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    terminal.press(KEYS.f5);
    await terminal.waitForText("Server & agent setup");
    await terminal.waitForText("Rename this chat…");
    assert.doesNotMatch(await terminal.text(), /Saved sessions…/);
    terminal.press(KEYS.down);
    await terminal.waitForText("Send later…");
    await terminal.waitForNoText("Rename this chat…");
    terminal.press(KEYS.down);
    await terminal.waitForText("Saved sessions…");
    terminal.press(KEYS.tab);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Saved sessions by agent");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Server & agent setup");
  });

  it("opens a group as a page where there is no room for two panes", async () => {
    const terminal = await open({ columns: 60 });
    await start(terminal, "Scripted");
    terminal.press(KEYS.f5);
    await terminal.waitForText("Server & agent setup");
    assert.doesNotMatch(await terminal.text(), /Rename this chat…/);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Rename this chat…");
    await terminal.waitForText("Esc: back");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Server & agent setup");
  });

  it("switches between grouped and flat menus, and back", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    terminal.press(KEYS.f5);
    await terminal.waitForText("This chat");
    assert.doesNotMatch(await terminal.text(), /Reset settings and state/);
    terminal.type("terminal client");
    await terminal.waitForText("Filter: terminal client");
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Group the menu by topic +on/);
    await terminal.click("Group the menu by topic");
    await terminal.waitForText(/Group the menu by topic +off/);
    terminal.press(KEYS.escape);
    await terminal.waitForText("Reset settings and state");
    assert.doesNotMatch(await terminal.text(), /Server & agent setup/);
    // The flat menu still filters across its entries.
    terminal.type("display of tool calls");
    await terminal.waitForText("Filter: display of tool calls");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Tool calls in every chat");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Reset settings and state");
    terminal.type("terminal client");
    await terminal.waitForText("Filter: terminal client");
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Group the menu by topic +off/);
    await terminal.click("Group the menu by topic");
    await terminal.waitForText(/Group the menu by topic +on/);
    terminal.press(KEYS.escape);
    await terminal.waitForText("Server & agent setup");
    assert.doesNotMatch(await terminal.text(), /Reset settings and state/);
  });
});
