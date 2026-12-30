// The rest of the chat menu and the mouse: subagents, saved sessions, forks,
// files, attachments, renaming, unsent texts and the reset.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { joinTui, openTui, openTuiMenu, pastGuard, promptTitle, startChatFromMenu, startTuiServer, typeAndSend, type RunningTui, type TuiServer, ALLOW_AND_START, CONNECTED, READY, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";
import { openKeptTexts } from "../src/tui/keptText.js";
import { readForAttachment } from "../src/tui/attachmentFile.js";
import { waitForAsync } from "./support/waitFor.js";
import { delay, untilTime } from "./support/ticks.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const until = (right: () => boolean, what = "the expected state"): Promise<void> =>
  untilTime(right, 5_000, what);

describe("terminal client: menu and mouse", function () {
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

  /** Everything with the mouse. */
  async function start(terminal: VirtualTerminal, consented = false): Promise<void> {
    await startChatFromMenu(terminal, "Scripted", { consent: consented ? "none" : "click" });
  }

  const say = typeAndSend;
  const menu = openTuiMenu;

  it("lists a subagent, opens it, and Esc goes back to the chat", async () => {
    const terminal = await open();
    await start(terminal);
    say(terminal, "subagents-hold");
    await terminal.waitForText(/Researcher +Running/);
    await terminal.click("* Researcher");
    const child = await terminal.waitForText("child working");
    assert.match(child, /Subagent · Researcher/);
    assert.doesNotMatch(child, /Enter: queue/, "a subagent has no message box");
    await menu(terminal, "This chat", "Stop this subagent");
    const stopDialog = await terminal.waitForText("Stop this subagent's work?");
    assert.equal(promptTitle(stopDialog), "Stop this subagent's work?");
    assert.equal(stopDialog.split("Stop this subagent's work?").length - 1, 1, "the question shows once");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Go to: Chat 1");
    terminal.press(KEYS.escape);
    await terminal.waitForText("This chat");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("This chat");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Enter: queue");
  });

  it("answers a subagent's permission request in its view", async () => {
    const terminal = await open();
    await start(terminal);
    say(terminal, "subagents");
    await terminal.waitForText(/Researcher +Needs input/);
    terminal.press(KEYS.f7);
    await terminal.waitForText("Chat 1");
    await terminal.click("* Researcher");
    await terminal.waitForText("Subagent · Researcher");
    await terminal.waitForText("Child permission");
    terminal.press(KEYS.tab);
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForText("child permission answered");
  });

  it("F7 says when no chat needs an answer, and goes to the one that does", async () => {
    const terminal = await open();
    terminal.press(KEYS.f7);
    await terminal.waitForText("No chat needs your answer.");
    await start(terminal);
    say(terminal, "permission");
    await terminal.waitForText("Needs input");
    await server.startChat("from the browser");
    await terminal.waitForText(/\n[ *]+Chat 2/);
    await terminal.click("Chat 2  ");
    await terminal.waitForText("from the browser");
    terminal.press(KEYS.f7);
    await terminal.waitForText(/> Chat 1/);
  });

  it("opens a saved session, forks at an answer and goes back before a message", async () => {
    const terminal = await open({}, { V2_AGENT_FORK: "1" });
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    await menu(terminal, "Project", "Saved sessions", "▸ Scripted", "V2 Earlier", "Open this session");
    await terminal.waitForText("Replayed answer");
    await terminal.waitForText(READY);
    await menu(terminal, "This chat", "Fork or go back at a message…");
    const page = await terminal.waitForText("Agent: Replayed answer");
    assert.match(page, /You: Earlier question/);
    await terminal.click("Edit here (rewind)");
    await terminal.waitForText("Remove and edit");
    await pastGuard();
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("Replayed answer");
    // The message comes back for editing.
    await terminal.waitForText(/─\n.*Earlier question\s*\n.*─/);
  });

  it("tells the terminal what the agents do", async () => {
    const terminal = await open();
    const states = (): string => terminal.statuses().map(status => status.state).join(" ");
    await start(terminal);
    assert.equal(states(), "idle");
    say(terminal, "permission");
    await terminal.waitForText("The agent asks for permission");
    await terminal.waitForText("Needs input |");
    assert.match(states(), /^idle (working )?blocked$/);
    assert.equal(terminal.statuses().at(-1)?.message, "1 chat needs your answer");
    // It is on the screen: only a terminal that reports its focus can tell.
    terminal.press("\x1b[I");
    await until(() => terminal.statuses().at(-1)?.state === "idle");
    terminal.press("\x1b[O");
    await until(() => terminal.statuses().at(-1)?.state === "blocked");
    terminal.press(KEYS.tab);
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForText(READY);
    await until(() => terminal.statuses().at(-1)?.state === "done");
    assert.match(states(), /blocked (working )?done$/);
    terminal.type("x");
    await until(() => terminal.statuses().at(-1)?.state === "idle");
  });

  it("forks a whole chat", async () => {
    const terminal = await open({}, { V2_AGENT_FORK: "1" });
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    await menu(terminal, "This chat", "Fork this chat");
    await terminal.waitForText(/\n[> *]+Chat 1[^\n]*\n +Scripted[\s\S]*\n[> *]+(Chat 1|Chat 2|Fork)[^\n]*\n +Scripted/);
  });

  it("renames a chat", async () => {
    const terminal = await open();
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    await menu(terminal, "This chat", "Rename this chat");
    await terminal.waitForText("Title");
    terminal.type(" renamed");
    await pastGuard();
    await terminal.click("  Rename");
    await terminal.waitForText(/> \* Chat 1 renamed/);
  });

  it("says why an agent did not start, with its own output", async () => {
    server = await startTuiServer(undefined, {}, { broken: { command: process.execPath, args: ["-e", "console.error('boom: no key'); process.exit(3)"], displayName: "Broken" } });
    tui = joinTui(server, { rows: 30 });
    const { terminal } = tui;
    await terminal.waitForText(CONNECTED);
    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Broken/);
    await terminal.click("Broken");
    await terminal.waitForText(ALLOW_AND_START);
    await pastGuard();
    await terminal.click(ALLOW_AND_START);
    const screen = await terminal.waitForText("The chat was not started");
    assert.match(screen, /Launch failed/);
    assert.match(screen, /boom: no key/);
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("The chat was not started");
    await start(terminal);
  });
});
