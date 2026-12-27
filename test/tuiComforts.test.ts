// Terminal client comforts on a real server: jumping, the editor, earlier
// messages, pins, the Markdown file, new text, notifications, and going on
// where the user was.

import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKeymap } from "../src/tui/keymap.js";
import { readLocalServer } from "../src/util/localServer.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { joinTui, startTui, startTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

const SHIFT_UP = "\x1b[1;2A";
const SHIFT_DOWN = "\x1b[1;2B";
const CTRL_R = "\x12";
const ALT_E = "\x1be";
const ALT_J = "\x1bj";
const pastGuard = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 450));

describe("terminal client: comforts", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await tui?.quit();
    tui = undefined;
    await server.dispose();
  });

  async function open(options: Parameters<typeof joinTui>[1] = {}): Promise<VirtualTerminal> {
    server = await startTuiServer();
    tui = joinTui(server, { rows: 30, ...options });
    await tui.terminal.waitForText("Connected");
    return tui.terminal;
  }

  /** Another chat with the same agent, which has its consent by now. */
  async function another(terminal: VirtualTerminal, prompt: string, title: string): Promise<void> {
    terminal.press(KEYS.f4);
    await terminal.waitForText(/Start a new chat with[\s\S]*Smoke/);
    terminal.type("echo");
    await terminal.waitForText("Filter: echo");
    terminal.press(KEYS.enter);
    await terminal.waitForText(new RegExp(`> [* ]*${title}`));
    await terminal.waitForText("Ready |");
    terminal.type(prompt);
    terminal.press(KEYS.enter);
    await terminal.waitForText(new RegExp(`Agent  copy[\\s┃]*\\n.*${prompt}`));
  }

  /** Choose in the open menu, page after page; the list below may show the same text. */
  async function pick(terminal: VirtualTerminal, ...entries: string[]): Promise<void> {
    for (const entry of entries) {
      terminal.type(entry);
      await terminal.waitForText(`Filter: ${entry}`);
      terminal.press(KEYS.enter);
      await terminal.waitForNoText(`Filter: ${entry}`);
    }
  }

  /** A chat the browser began; the answer names the prompt. */
  async function chat(terminal: VirtualTerminal, prompt: string, title: string): Promise<string> {
    const chatId = await server.startChat(prompt);
    await terminal.waitForText(title);
    await terminal.click(`${title}  `);
    await terminal.waitForText(/Ready \|/);
    return chatId;
  }

  async function menu(terminal: VirtualTerminal, entry: string): Promise<void> {
    terminal.press(KEYS.f5);
    await terminal.waitForText("Letters: filter");
    terminal.type(entry);
    await terminal.waitForText(`Filter: ${entry}`);
    terminal.press(KEYS.enter);
  }

  it("jumps between the user's messages, also from the menu", async () => {
    const terminal = await open({ rows: 16 });
    const chatId = await chat(terminal, "first question", "Conversation 1");
    server.send(chatId, `second question ${"long ".repeat(400)}`);
    await terminal.waitForText(/Working[\s\S]*Working|Ready \|/);
    server.send(chatId, "third question");
    await terminal.waitForText("third question");
    await terminal.waitForText(/Ready \|/);
    terminal.press(KEYS.end);
    for (let i = 0; i < 6 && !(await terminal.text()).includes("first question"); i++) {
      terminal.press(SHIFT_UP);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    await terminal.waitForText("first question");
    terminal.press(SHIFT_UP);
    await terminal.waitForText("No message of yours is further up.");
    terminal.press(SHIFT_DOWN);
    await terminal.waitForText("second question");
    await terminal.waitForNoText("first question");
    await menu(terminal, "message before");
    await terminal.waitForText("first question");
  });

  it("lists the user's messages of the chat and goes to the chosen one", async () => {
    const terminal = await open({ rows: 16 });
    const chatId = await chat(terminal, "first question", "Conversation 1");
    server.send(chatId, `second question ${"long ".repeat(400)}`);
    await terminal.waitForText(/Working[\s\S]*Working|Ready \|/);
    server.send(chatId, "third question");
    await terminal.waitForText("third question");
    await terminal.waitForText(/Ready \|/);
    terminal.press(ALT_J);
    await terminal.waitForText(/third question\s+3 of 3[\s\S]*first question\s+1 of 3/);
    terminal.type("first");
    await terminal.waitForText("Filter: first");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Scrolled (End: newest)");
    await terminal.waitForText("first question");
    await menu(terminal, "your messages");
    await terminal.waitForText("3 of 3");
  });

  it("writes the message in the editor, and keeps the text when the editor fails", async () => {
    const seen: string[] = [];
    let fail = false;
    const terminal = await open({
      editFile: async path => {
        if (fail) throw new Error("no such editor");
        seen.push(await readFile(path, "utf8"));
        await writeFile(path, "from the editor\nsecond line\x1b[31m\n");
      },
    });
    terminal.press(ALT_E);
    await terminal.waitForText("Open a chat first.");
    await chat(terminal, "hello", "Conversation 1");
    terminal.type("a draft");
    terminal.press(ALT_E);
    await terminal.waitForText("second line");
    assert.deepEqual(seen, ["a draft"]);
    assert.doesNotMatch(terminal.written(), /second line\x1b\[31m/);
    fail = true;
    terminal.press(ALT_E);
    await terminal.waitForText("The editor did not start");
    await terminal.waitForText("from the editor");
  });

  it("finds an earlier message of another chat and puts it into the box without sending it", async () => {
    const terminal = await open();
    terminal.press(CTRL_R);
    await terminal.waitForText("Open a chat first");
    await chat(terminal, "deploy the website", "Conversation 1");
    await another(terminal, "something else", "Conversation 2");
    terminal.type("please ");
    terminal.press(CTRL_R);
    await terminal.waitForText("deploy the website");
    terminal.type("website");
    await terminal.waitForText("Filter: website");
    terminal.press(KEYS.enter);
    await terminal.waitForText("please deploy the website");
    await terminal.waitForText(/Ready \|/);
  });

  it("stops saving messages and removes the saved ones", async () => {
    const terminal = await open();
    await chat(terminal, "a secret", "Conversation 1");
    await menu(terminal, "Saving messages");
    await terminal.waitForText("They can contain");
    await terminal.click("Do not save sent");
    await terminal.waitForText("The setting is changed.");
    terminal.press(CTRL_R);
    await terminal.waitForText("Saving messages is turned off");
  });

  it("a dialog's button takes a second click right after one that came too early", async () => {
    const terminal = await open();
    await chat(terminal, "one", "Conversation 1");
    await menu(terminal, "Send later");
    await terminal.waitForText("For example: 20m");
    await terminal.click("ancel  "); // ignored: the question has just appeared. Not on the first letter
    await new Promise(resolve => setTimeout(resolve, 420));
    await terminal.click("ancel  ");
    await terminal.waitForNoText("For example: 20m");
  });

  it("a menu entry takes every quick click", async () => {
    const terminal = await open();
    await chat(terminal, "one", "Conversation 1");
    terminal.press(KEYS.f5);
    await terminal.waitForText("Letters: filter");
    terminal.type("terminal client");
    await terminal.waitForText("Filter: terminal client");
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Show scrollbars.* on/);
    for (const mark of ["off", "on", "off"]) {
      await terminal.click("crollbars where");
      await terminal.waitForText(new RegExp(`Show scrollbars.* ${mark}`));
    }
  });

  it("sends a message later, changes it, and sends it now", async () => {
    const terminal = await open();
    await chat(terminal, "one", "Conversation 1");
    await menu(terminal, "Send later");
    await terminal.waitForText("For example: 20m");
    terminal.type("soon");
    await pastGuard();
    await terminal.click("  Send later");
    await terminal.waitForText("Send later: For example");
    terminal.type("for later");
    await terminal.waitForText("for later");
    await menu(terminal, "Send later");
    await terminal.waitForText("For example: 20m");
    terminal.type("2h");
    await pastGuard();
    await terminal.click("  Send later");
    await terminal.waitForText(/1 scheduled\s*[┃│\s]*\[Sends (today|tomorrow) at \d\d:\d\d\] for later/);
    await menu(terminal, "Queued messages");
    await pick(terminal, "for later", "Change the text");
    await terminal.waitForText("Message text");
    terminal.type(" on");
    await pastGuard();
    await terminal.click("  Save");
    await terminal.waitForText(/\] for later on/);
    await menu(terminal, "Queued messages");
    await pick(terminal, "for later on", "Send now");
    await terminal.waitForText(/Agent  copy[\s┃]*\n.*for later on/);
    await terminal.waitForNoText("1 scheduled");
  });

  it("goes on after a usage limit from the menu", async () => {
    const terminal = await open();
    const { chatId } = await launchViaConsent(server.browser, server.projectId, "scripted", { fromPresentedChat: true });
    await server.runtime.waitForChatReady(chatId);
    server.send(chatId, "usage-limit please");
    await terminal.waitForText("Conversation 1");
    await terminal.click("Conversation 1  ");
    await terminal.waitForText(/Usage limit reached\. It resets (today|tomorrow) at \d\d:\d\d\. \(F5: continue later\)/);
    await menu(terminal, "Continue to");
    await terminal.waitForText(/1 scheduled[\s\S]*\] Continue where you left off/);
    await terminal.waitForNoText("Usage limit reached. It");
  });

  it("goes on by itself after a usage limit when the chat is set to", async () => {
    const terminal = await open();
    const { chatId } = await launchViaConsent(server.browser, server.projectId, "scripted", { fromPresentedChat: true });
    await server.runtime.waitForChatReady(chatId);
    await terminal.waitForText("Conversation 1");
    await terminal.click("Conversation 1  ");
    await menu(terminal, "Continue by itself");
    await terminal.waitForNoText("Filter: Continue");
    await pick(terminal, "Any limit");
    server.send(chatId, "usage-limit please");
    await terminal.waitForText(/1 scheduled[\s\S]*\] Continue where you left off/);
  });

  it("a text that the server gives back is not also kept on this computer", async () => {
    const keptTextsPath = join(tmpdir(), `tui-unsent-${process.pid}-${Date.now()}.json`);
    try {
      let terminal = await open({ keptTextsPath });
      const chatId = await chat(terminal, "one", "Conversation 1");
      terminal.type("half a thought");
      await terminal.waitForText("half a thought");
      await tui!.quit();
      assert.match(await readFile(keptTextsPath, "utf8"), /half a thought/, "this server is not the client's own and may go on without it");
      const { agentName, cwd } = server.runtime.server.projects.get(server.projectId)!.application()!.registry.get(chatId)!;
      server.runtime.server.historyDocuments.forProject(server.projectId).unsent.giveBack("earlier", [{ agentName, cwd, draft: "half a thought", rows: [] }]);
      tui = joinTui(server, { rows: 30, keptTextsPath });
      terminal = tui.terminal;
      await terminal.waitForText("1 unsent text");
      terminal.press(KEYS.f4);
      await terminal.waitForText(/Start a new chat with[\s\S]*Smoke/);
      terminal.type("echo");
      await terminal.waitForText("Filter: echo");
      terminal.press(KEYS.enter);
      await terminal.waitForText(/─\s*\n.*half a thought/);
      let left = "half a thought";
      for (const end = Date.now() + 10_000; left.includes("half a thought") && Date.now() < end;) {
        await new Promise(resolve => setTimeout(resolve, 25));
        left = await readFile(keptTextsPath, "utf8").catch(() => "");
      }
      assert.doesNotMatch(left, /half a thought/);
    } finally {
      await rm(keptTextsPath, { force: true });
    }
  });

  it("pins a chat to the top and unpins it", async () => {
    const terminal = await open();
    await chat(terminal, "one", "Conversation 1");
    // Another agent: every process of the echo agent has the same session id.
    terminal.press(KEYS.f4);
    await terminal.waitForText(/Start a new chat with[\s\S]*Scripted/);
    await terminal.click("Scripted");
    await terminal.waitForText("Allow and start");
    await pastGuard();
    await terminal.click("Allow and start");
    await terminal.waitForText("Ready |");
    terminal.type("two");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Answer to: two");
    await terminal.waitForText(/Conversation 1[\s\S]*> [* ]*Conversation 2/);
    await menu(terminal, "Pin this chat");
    await terminal.waitForText(/> [* ]*Conversation 2[^\n]*\n *Pinned, Scripted[\s\S]*Conversation 1/);
    await menu(terminal, "Unpin this chat");
    await terminal.waitForNoText("Pinned, Scripted");
  });

  it("keeps the keys in the search box while the chat goes on", async () => {
    const terminal = await open();
    const chatId = await chat(terminal, "first words", "Conversation 1");
    terminal.press("\x1bk"); // Alt+K
    await terminal.waitForText("Find in transcript");
    terminal.type("wor");
    const [, total] = /wor +\d+\/(\d+)/.exec(await terminal.waitForText(/wor +\d+\/\d+/))!;
    server.send(chatId, "second words");
    // The view stays at the match; the message and its answer are counted.
    await terminal.waitForText(new RegExp(`wor +\\d+/${Number(total) + 2}`));
    terminal.type("ds");
    await terminal.waitForText(/ words +\d+\/\d+/);
    terminal.press("\x1bs"); // Alt+S sends from the message box only
    terminal.press("\x1bk");
    await terminal.waitForNoText("Shift+Enter");
    terminal.type("draft");
    assert.match(await terminal.waitForText("draft"), /│ draft/);
  });

  it("saves the chat as Markdown and never over another file", async () => {
    server = await startTuiServer();
    const cwd = join(server.runtime.root, "out");
    await mkdir(cwd);
    tui = joinTui(server, { rows: 30, cwd });
    const { terminal } = tui;
    await terminal.waitForText("Connected");
    await chat(terminal, "write this down", "Conversation 1");
    for (const outcome of ["Saved: ", "There is something with this name already"]) {
      await menu(terminal, "Save as Markdown");
      await terminal.waitForText("New file on this computer");
      await pastGuard();
      await terminal.click("Save  ");
      await terminal.waitForText(outcome);
    }
    const text = await readFile(join(cwd, "Conversation-1.md"), "utf8");
    assert.match(text, /^# Conversation 1\n\n## You\n\nwrite this down\n\n## Echo\n/);
  });

  it("marks new text and rings while the terminal is in the background", async () => {
    const terminal = await open();
    const chatId = await chat(terminal, "hello", "Conversation 1");
    terminal.press(SHIFT_DOWN);
    await new Promise(resolve => setTimeout(resolve, 300));
    server.send(chatId, "seen at once");
    await terminal.waitForText("seen at once");
    await terminal.waitForText(/Ready \|/);
    assert.doesNotMatch(await terminal.text(), /New since you left/);
    assert.doesNotMatch(terminal.written(), /\x1b\]9;/);

    terminal.press(KEYS.focusOut);
    server.send(chatId, "while you were away");
    await terminal.waitForText(/New since you left[\s\S]*while you were away/);
    await terminal.waitForText(/Ready \|/);
    assert.match(terminal.written(), /\x07\x1b\]9;Schaltpult: The agent finished\x07/);
    const before = terminal.written().length;
    Object.assign(terminal, { programStatusSupported: true });
    server.send(chatId, "without a bell");
    await terminal.waitForText("without a bell");
    await terminal.waitForText(/Ready \|/);
    assert.match(terminal.written().slice(before), /\x1b\]9;Schaltpult: The agent finished\x07/);
    assert.doesNotMatch(terminal.written().slice(before), /\x07\x1b\]9;/, "such a terminal shows the end itself");
    terminal.press(KEYS.focusIn);
    terminal.type("answer");
    await terminal.waitForText("New since you left");
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("New since you left");
  });

  it("stays quiet when notifications are off", async () => {
    const terminal = await open();
    const chatId = await chat(terminal, "hello", "Conversation 1");
    await menu(terminal, "This terminal client");
    await terminal.waitForText(/Bell and notification.* on/);
    await terminal.click("Bell and notification");
    await terminal.waitForText(/Bell and notification.* off/);
    terminal.press(KEYS.escape);
    terminal.press(KEYS.escape);
    terminal.press(KEYS.focusOut);
    server.send(chatId, "quietly");
    await terminal.waitForText("New since you left");
    await terminal.waitForText(/Ready \|/);
    assert.doesNotMatch(terminal.written(), /\x1b\]9;/);
  });

  it("goes on in the last project and chat, unless the user asks for the list or starts in another project", async () => {
    server = await startTuiServer();
    const viewSettingsPath = join(server.runtime.root, "kept", "tui-view.json");
    const start = (options: { cwd?: string; choose?: boolean; project?: string } = {}): VirtualTerminal => {
      tui = startTui({ kind: "own", serverArgs: [] }, {
        rows: 30, viewSettingsPath, cwd: tmpdir(), findServer: () => readLocalServer(server.runtime.stateDir), ...options,
      });
      return tui.terminal;
    };
    let terminal = start();
    await terminal.waitForText("Choose a project");
    await tui!.quit();

    terminal = start({ project: server.projectDir });
    await terminal.waitForText("Connected");
    await chat(terminal, "the first chat", "Conversation 1");
    await another(terminal, "the second chat", "Conversation 2");
    await terminal.click("Conversation 1  ");
    await terminal.waitForText(/You[\s\S]*the first chat/);
    await tui!.quit();

    terminal = start();
    await terminal.waitForText(/> Conversation 1[\s\S]*/);
    await terminal.waitForText("the first chat");
    await tui!.quit();

    terminal = start({ choose: true });
    await terminal.waitForText("Choose a project");
    await tui!.quit();

    const other = join(server.projectDir, "other-place");
    await mkdir(other);
    terminal = start({ project: other });
    await terminal.waitForText("This project has no chats");
    await tui!.quit();
    terminal = start({ cwd: server.projectDir });
    await terminal.waitForText("Conversation 1");
  });

  it("names and uses the user's own keys, and says what is wrong with them", async () => {
    const terminal = await open({ keys: createKeymap({ menu: "ctrl+g", find: "f10" }), notice: "tui-settings.json: a problem" });
    await terminal.waitForText("a problem");
    await terminal.waitForText(/Chats \(F10: find\)[\s\S]*Ctrl\+G menu/);
    terminal.press("\x07");
    await terminal.waitForText("Letters: filter");
  });
});
