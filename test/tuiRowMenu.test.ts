// The context menu of the terminal client's lists: right click, or Alt+M.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openTui, pastGuard, promptTitle, startChatFromMenu, startTuiServer, type RunningTui, type TuiServer, CONNECTED, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

const ALT_M = "\x1bm";
describe("terminal client: context menus", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function open(): Promise<VirtualTerminal> {
    server = await startTuiServer();
    tui = await openTui(server, { rows: 40, columns: 130 });
    const { terminal } = tui;
    await start(terminal, 1);
    return terminal;
  }

  async function start(terminal: VirtualTerminal, at: number): Promise<void> {
    await startChatFromMenu(terminal, "Scripted", { consent: at === 1 ? "click" : "none" });
    await terminal.waitForText(new RegExp(`> [* ]*Chat ${at}`));
  }

  it("pins, renames and stops a chat that is not the open one", async () => {
    const terminal = await open();
    terminal.type("hello");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Answer to: hello"); // an empty chat cannot be pinned
    terminal.type("cancel-inserted"); // works until it is stopped
    terminal.press(KEYS.enter);
    await terminal.waitForText("Working |");
    await start(terminal, 2);
    await terminal.rightClick("Chat 1");
    const screen = await terminal.waitForText("Pin chat to the top");
    assert.match(screen, /Chat 1[\s\S]*Rename chat…[\s\S]*Stop turn[\s\S]*Stop and close chat[\s\S]*New chat with this agent/);
    assert.doesNotMatch(screen, /needing input/, "no chat waits");
    await terminal.click("Pin chat to the top");
    await terminal.waitForText("Pinned");
    await terminal.waitForText(/> [* ]*Chat 2/);

    await terminal.rightClick("Chat 1");
    await terminal.waitForText("Unpin chat");
    await terminal.click("Rename chat…");
    await terminal.waitForText("Rename this chat");
    terminal.type("!");
    await pastGuard();
    await terminal.click("  Rename");
    await terminal.waitForText("Chat 1!");

    await terminal.rightClick("Chat 1!");
    await terminal.click("Stop and close chat");
    assert.equal(promptTitle(await terminal.waitForText("Stop and close Chat 1!?")), "Stop and close Chat 1!?");
    terminal.press(KEYS.tab);
    await pastGuard();
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("Chat 1!");
    await terminal.waitForText(/> [* ]*Chat 2/);
  });

  it("marks all chats as read, offered only while one is unread", async () => {
    const terminal = await open();
    await start(terminal, 2);
    await terminal.rightClick("Chat 1");
    assert.doesNotMatch(await terminal.waitForText("Mark as unread"), /Mark all read/);
    await terminal.click("Mark as unread");
    await terminal.waitForText("* Chat 1");
    await terminal.rightClick("Chat 2");
    await terminal.waitForText("Mark all read");
    await terminal.click("Mark all read");
    await terminal.waitForNoText("* Chat 1");
  });

  /** Chat 1 works and has a queued message; its close needs an answer. */
  async function askedToClose(rows: number, columns: number): Promise<VirtualTerminal> {
    const terminal = await open();
    terminal.type("cancel-inserted");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Working |");
    terminal.type("later");
    terminal.press(KEYS.enter);
    await terminal.waitForText("1 queued");
    terminal.resize(columns, rows);
    terminal.press(ALT_M);
    await terminal.waitForText("Stop and close chat");
    await terminal.click("Stop and close chat");
    await terminal.waitForText("Stop and close thi");
    return terminal;
  }

  for (const [name, columns] of [["wide", 130], ["narrow", 70]] as const) {
    it(`asks in a window with the keyboard before a chat with a queue closes (${name})`, async () => {
      const terminal = await askedToClose(40, columns);
      await pastGuard();
      terminal.press(KEYS.enter); // "Keep open" comes first
      await terminal.waitForNoText("Stop and close thi");
      assert.match(await terminal.text(), /1 queued/);
      terminal.press(ALT_M);
      await terminal.waitForText("Stop and close chat");
      await terminal.click("Stop and close chat");
      await terminal.waitForText("Stop and close thi");
      terminal.press(KEYS.escape);
      await terminal.waitForNoText("Stop and close thi");
      assert.match(await terminal.text(), /1 queued/);
      terminal.press(ALT_M);
      await terminal.waitForText("Stop and close chat");
      await terminal.click("Stop and close chat");
      await terminal.waitForText("Stop and close thi");
      await pastGuard();
      terminal.press(KEYS.down);
      terminal.press(KEYS.enter);
      await terminal.waitForText("This chat was stopped.");
    });
  }

  it("closes with Esc and with a click beside it, and Alt+M opens it for the open chat", async () => {
    const terminal = await open();
    await terminal.rightClick("Chat 1");
    await terminal.waitForText("Rename chat…");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Rename chat…");
    await terminal.rightClick("Chat 1");
    await terminal.waitForText("Rename chat…");
    await terminal.click(CONNECTED);
    await terminal.waitForNoText("Rename chat…");
    terminal.press(ALT_M);
    await terminal.waitForText("Rename chat…");
    // Another row takes the menu over; the chat menu also offers New chat with this agent.
    await terminal.rightClick("▸ Scripted");
    await terminal.waitForNoText("Rename chat…");
    assert.match(await terminal.text(), /New chat with this agent/);
  });

  it("starts, edits and removes an agent, and copies the id of a session", async () => {
    const terminal = await open();
    await terminal.click("▸ Scripted");
    await terminal.waitForText("V2 Earlier");
    await terminal.rightClick("V2 Earlier");
    await terminal.waitForText("Open this session");
    await terminal.click("Copy session ID");
    await terminal.waitForNoText("Open this session");
    assert.match(terminal.written(), /\x1b\]52;/);

    await terminal.rightClick("▾ Scripted");
    await terminal.click("New chat with this agent");
    await terminal.waitForText(/> [* ]*Chat 2/);
    await terminal.rightClick("▸ Echo");
    await terminal.click("Edit…");
    await terminal.waitForText("Display name");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Remove for all projects…");
    await terminal.click("Remove for all projects…");
    await terminal.waitForText(/Remove .*Echo/i);
    const stored = JSON.parse(await readFile(join(server.runtime.root, "agents.json"), "utf8")) as Record<string, unknown>;
    assert.equal(Object.keys(stored).length > 0, true, "nothing goes before the answer");
  });
});
