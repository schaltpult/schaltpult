// The context menu of the terminal client's lists: right click, or Alt+M.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openTui, pastGuard, startChatFromMenu, startTuiServer, type RunningTui, type TuiServer, CONNECTED, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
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
    await terminal.waitForText(new RegExp(`> [* ]*Conversation ${at}`));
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
    await terminal.rightClick("Conversation 1");
    const screen = await terminal.waitForText("Pin conversation to the top");
    assert.match(screen, /Conversation 1[\s\S]*Rename conversation[\s\S]*Cancel turn[\s\S]*Stop and close conversation[\s\S]*New conversation with this agent/);
    assert.doesNotMatch(screen, /needing input/, "no chat waits");
    await terminal.click("Pin conversation to the top");
    await terminal.waitForText("Pinned");
    await terminal.waitForText(/> [* ]*Conversation 2/);

    await terminal.rightClick("Conversation 1");
    await terminal.waitForText("Unpin conversation");
    await terminal.click("Rename conversation");
    await terminal.waitForText("Rename this chat");
    terminal.type("!");
    await pastGuard();
    await terminal.click("  Rename");
    await terminal.waitForText("Conversation 1!");

    await terminal.rightClick("Conversation 1!");
    await terminal.click("Stop and close conversation");
    await terminal.waitForText("Stop Conversation 1!?");
    terminal.press(KEYS.tab);
    await pastGuard();
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("Conversation 1!");
    await terminal.waitForText(/> [* ]*Conversation 2/);
  });

  it("marks all chats as read, offered only while one is unread", async () => {
    const terminal = await open();
    await start(terminal, 2);
    await terminal.rightClick("Conversation 1");
    assert.doesNotMatch(await terminal.waitForText("Mark as unread"), /Mark all read/);
    await terminal.click("Mark as unread");
    await terminal.waitForText("* Conversation 1");
    await terminal.rightClick("Conversation 2");
    await terminal.waitForText("Mark all read");
    await terminal.click("Mark all read");
    await terminal.waitForNoText("* Conversation 1");
  });

  /** Conversation 1 works and has a queued message; its close needs an answer. */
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
    await terminal.waitForText("Stop and close conversation");
    await terminal.click("Stop and close conversation");
    await terminal.waitForText("Stop this conversa");
    return terminal;
  }

  for (const [name, columns] of [["wide", 130], ["narrow", 70]] as const) {
    it(`asks in a window with the keyboard before a chat with a queue closes (${name})`, async () => {
      const terminal = await askedToClose(40, columns);
      await pastGuard();
      terminal.press(KEYS.enter); // "Keep it" comes first
      await terminal.waitForNoText("Stop this conversa");
      assert.match(await terminal.text(), /1 queued/);
      terminal.press(ALT_M);
      await terminal.waitForText("Stop and close conversation");
      await terminal.click("Stop and close conversation");
      await terminal.waitForText("Stop this conversa");
      terminal.press(KEYS.escape);
      await terminal.waitForNoText("Stop this conversa");
      assert.match(await terminal.text(), /1 queued/);
      terminal.press(ALT_M);
      await terminal.waitForText("Stop and close conversation");
      await terminal.click("Stop and close conversation");
      await terminal.waitForText("Stop this conversa");
      await pastGuard();
      terminal.press(KEYS.down);
      terminal.press(KEYS.enter);
      await terminal.waitForText("This conversation was stopped.");
    });
  }

  it("closes with Esc and with a click beside it, and Alt+M opens it for the open chat", async () => {
    const terminal = await open();
    await terminal.rightClick("Conversation 1");
    await terminal.waitForText("Rename conversation");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Rename conversation");
    await terminal.rightClick("Conversation 1");
    await terminal.waitForText("Rename conversation");
    await terminal.click(CONNECTED);
    await terminal.waitForNoText("Rename conversation");
    terminal.press(ALT_M);
    await terminal.waitForText("Rename conversation");
    // Another row takes the menu over.
    await terminal.rightClick("+ Scripted");
    await terminal.waitForText("New chat with this agent");
    assert.doesNotMatch(await terminal.text(), /Rename conversation/);
  });

  it("starts, edits and removes an agent, and copies the id of a session", async () => {
    const terminal = await open();
    await terminal.click("+ Scripted");
    await terminal.waitForText("V2 Earlier");
    await terminal.rightClick("V2 Earlier");
    await terminal.waitForText("Open this session");
    await terminal.click("Copy the session id");
    await terminal.waitForNoText("Open this session");
    assert.match(terminal.written(), /\x1b\]52;/);

    await terminal.rightClick("- Scripted");
    await terminal.click("New chat with this agent");
    await terminal.waitForText(/> [* ]*Conversation 2/);
    await terminal.rightClick("+ Echo");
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
