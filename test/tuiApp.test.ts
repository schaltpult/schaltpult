// The terminal client end to end: a real server, a real agent, and a terminal
// emulator that shows what a user would see.

import assert from "node:assert/strict";
import { hashPassword } from "../src/server/authFile.js";
import { startTui, startTuiServer, type RunningTui, type TuiServer, CONNECTED, READY, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
import { KEYS } from "./support/virtualTerminal.js";
import { delay } from "./support/ticks.js";

const PASSWORD = "CorrectHorseBatteryStaple";

describe("terminal client", function () {
  this.timeout(30_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  let passwordHash: string;
  before(async () => { passwordHash = await hashPassword(PASSWORD); });
  beforeEach(async () => { server = await startTuiServer({ username: "alice", passwordHash }); });
  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function signIn(options: Parameters<typeof startTui>[1] = {}): Promise<RunningTui> {
    tui = startTui({ kind: "remote", origin: server.origin }, options);
    const { terminal } = tui;
    await terminal.waitForText("Login link or username");
    terminal.type("alice");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Password");
    terminal.type(PASSWORD);
    terminal.press(KEYS.enter);
    return tui;
  }

  it("signs in by password without showing it, and opens a chat that is also open in the browser", async () => {
    const chatId = await server.startChat("first words");
    const { terminal } = await signIn();
    await terminal.waitForText("Choose a project");
    assert.doesNotMatch(terminal.written(), new RegExp(PASSWORD));
    terminal.press(KEYS.enter);
    await terminal.waitForText("Ready");
    terminal.press(KEYS.enter);
    await terminal.waitForText("first words");
    // The browser keeps the chat: this client is a second view, not a takeover.
    server.send(chatId, "second words from the browser");
    const screen = await terminal.waitForText(/Agent\s[\s\S]*second words from the browser/);
    assert.match(screen, /Connected/);
  });

  it("refuses a wrong password with the reason and asks again", async () => {
    tui = startTui({ kind: "remote", origin: server.origin });
    const { terminal } = tui;
    await terminal.waitForText("Login link or username");
    terminal.type("alice");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Password");
    terminal.type("wrong");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Wrong username or password.");
  });

  it("explains why a directory cannot be opened and offers the list again", async () => {
    const { terminal } = await signIn({ project: "relative/path" });
    await terminal.waitForText("Give the full path, starting with /.");
    await terminal.waitForText("Choose a project");
  });

  it("holds the scroll position while text arrives, and End follows again", async () => {
    const { terminal } = await signIn({ project: server.projectDir, rows: 20 });
    await terminal.waitForText(CONNECTED);
    const chatId = await server.startChat(Array.from({ length: 60 }, (_, i) => `line ${i}\n`).join("\n"));
    await terminal.waitForText("Working");
    terminal.press(KEYS.end); // the newest chat is the last list entry
    terminal.press(KEYS.enter);
    await terminal.waitForText("line 59");
    await terminal.waitForText(READY);
    for (let i = 0; i < 3; i++) terminal.press(KEYS.pageUp);
    const held = await terminal.waitForText("End: newest");
    server.send(chatId, "arrived below");
    // Negative window: an update would be painted within this window if the
    // held scroll view followed it.
    await delay(600);
    const rows = (text: string): string[] => text.split("\n").filter(row => /line \d+/.test(row)).map(row => /line \d+/.exec(row)![0]);
    const later = await terminal.text();
    assert.ok(rows(held).length > 3);
    assert.deepEqual(rows(later), rows(held));
    assert.doesNotMatch(later, /arrived below/);
    terminal.press(KEYS.end);
    await terminal.waitForText("arrived below");
  });

  it("stays usable from 40 to 200 columns, and says so when it is too small", async () => {
    await server.startChat(`wide ${"word ".repeat(60)}last-word`);
    const { terminal } = await signIn({ project: server.projectDir });
    await terminal.waitForText(CONNECTED);
    terminal.press(KEYS.enter);
    await terminal.waitForText(READY);
    for (const width of [200, 120, 80, 40]) {
      terminal.resize(width, 24);
      // Wrapped, not cut: the end of a long line is there at every width.
      await terminal.waitForText(width >= 90
        ? /^project-\S+ ▾[^\n]*\nAgents[\s\S]*\nChats[\s\S]*last-word[\s\S]*\nConnected[^\n]*$/
        : /^project-\S+ ▾[^\n]*\nConversation 1[\s\S]*last-word[\s\S]*\nConnected[^\n]*$/);
      if (width < 90) {
        terminal.press(KEYS.f2);
        await terminal.waitForText("Enter: open");
        terminal.press(KEYS.escape);
        await terminal.waitForNoText("Enter: open");
      }
    }
    terminal.resize(30, 8);
    await terminal.waitForText("Terminal too small: 30x8.");
    terminal.resize(120, 24);
    await terminal.waitForText("last-word");
  });

  it("marks a chat read only after a key in a focused terminal", async () => {
    const chatId = await server.startChat("unread probe");
    const { terminal } = await signIn({ project: server.projectDir });
    await terminal.waitForText(CONNECTED);
    terminal.press(KEYS.enter);
    await terminal.waitForText(READY);
    const unread = async (): Promise<boolean> => (await terminal.screen()).some(row => /^[> ] \* /.test(row));
    terminal.press(KEYS.focusOut);
    server.send(chatId, "arrives unseen");
    await terminal.waitForText("* Conversation 1");
    await terminal.waitForText(READY);
    terminal.press(KEYS.down);
    // Negative window: a key in an unfocused terminal would mark the chat read
    // within this window if it were honoured.
    await delay(300);
    assert.equal(await unread(), true);
    terminal.press(KEYS.focusIn);
    terminal.press(KEYS.down);
    await terminal.waitForNoText("* ");
  });

  it("reconnects after a lost connection and shows what it missed", async () => {
    const { terminal } = await signIn({ project: server.projectDir });
    // Also before any chat exists: the list alone must be worth reconnecting.
    await terminal.waitForText(CONNECTED);
    server.dropConnections();
    await terminal.waitForText("\nReconnecting |");
    await terminal.waitForText("\nConnected |");
    const chatId = await server.startChat("before the loss");
    await terminal.waitForText("Conversation 1");
    terminal.press(KEYS.enter);
    await terminal.waitForText("before the loss");
    await terminal.waitForText(READY);
    server.dropConnections();
    server.send(chatId, "during the loss");
    await terminal.waitForText("\nReconnecting |");
    const screen = await terminal.waitForText(/before the loss[\s\S]*(during the loss[\s\S]*){2}\nConnected/);
    assert.equal(screen.match(/during the loss/g)!.length, 2); // the question and its echo, once each
  });

  it("asks before it quits, restores the terminal and leaves no transcript behind", async () => {
    await server.startChat("private words");
    const running = await signIn({ project: server.projectDir });
    const { terminal } = running;
    await terminal.waitForText(CONNECTED);
    terminal.press(KEYS.end);
    terminal.press(KEYS.enter);
    await terminal.waitForText("private words");
    assert.equal(terminal.alternate(), true);
    terminal.press(KEYS.ctrlC);
    await terminal.waitForText("Press Ctrl+C again to quit.");
    assert.equal(running.ended(), undefined);
    terminal.press(KEYS.ctrlC);
    await running.quit();
    assert.equal(running.ended(), null);
    await terminal.text();
    assert.equal(terminal.alternate(), false);
    assert.doesNotMatch(terminal.scrollbackText(), /private words/);
    assert.match(terminal.written(), /\x1b\[\?25h[^\x1b]*(\x1b\[\?2026l)?$/);
  });

  it("shows hostile text as text", async () => {
    const hostile = "before \x1b]52;c;aGFja2Vk\x07\x1b[2J\x1b]8;;http://evil.example\x07 \u009b31m &#27;[2J \u202eafter";
    await server.startChat(hostile);
    const { terminal } = await signIn({ project: server.projectDir });
    await terminal.waitForText(CONNECTED);
    const from = terminal.written().length;
    terminal.press(KEYS.end);
    terminal.press(KEYS.enter);
    const screen = await terminal.waitForText("&#27;[2J");
    assert.match(screen, /before/);
    const written = terminal.written().slice(from);
    assert.doesNotMatch(written, /\x1b\]52|evil\.example|\x1b\[2J|\u009b|\u202e/);
  });

  it("returns to the sign-in when the server ends the session", async () => {
    const { terminal } = await signIn({ project: server.projectDir });
    await terminal.waitForText(CONNECTED);
    await fetch(`${server.origin}/api/logout`, { method: "POST", headers: { origin: server.origin, cookie: server.cookie } });
    await terminal.waitForText("The server ended this session. Sign in again.");
  });
});
