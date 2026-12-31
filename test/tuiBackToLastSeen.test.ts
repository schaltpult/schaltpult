// The terminal's "Back to last seen" link against the real server: the line
// at the bottom, the chat-menu entry, and the return to the first unseen row.

import assert from "node:assert/strict";
import { openTui, startTuiServer, READY, MENU_FILTER, disposeTui, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

describe("terminal client: back to last seen", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  it("goes back to the first unseen row from the line, and offers it in the chat menu while it would be shown", async () => {
    server = await startTuiServer();
    tui = await openTui(server, { rows: 16, columns: 100 });
    const terminal: VirtualTerminal = tui.terminal;
    const chatId = await server.startChat("hello");
    await terminal.waitForText("Chat 1");
    await terminal.click("Chat 1  ");
    await terminal.waitForText(READY);

    // Sending clears the link from the chat content seen on arrival.
    terminal.type("ready");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Working |");
    await terminal.waitForText(READY);

    terminal.press(KEYS.focusOut);
    server.send(chatId, `away ${"the quick brown fox jumps over the lazy dog ".repeat(30)}`);
    await terminal.waitForText("Back to last seen", 10_000);
    assert.doesNotMatch(await terminal.text(), /Since you left/, "the new-text line is above the view");

    terminal.press(KEYS.f5);
    await terminal.waitForText(MENU_FILTER);
    terminal.type("back to last seen");
    await terminal.waitForText("Filter: back to last seen");
    assert.match(await terminal.text(), /Back to last seen/);
    terminal.press(KEYS.escape);
    terminal.press(KEYS.escape);
    await terminal.waitForText("Back to last seen");

    terminal.press(KEYS.focusIn);
    await terminal.click("Back to last seen");
    await terminal.waitForText("Since you left");
    assert.match(await terminal.text(), /Scrolled \(End: newest\)/);
    assert.doesNotMatch(await terminal.text(), /Back to last seen/);
  });
});
