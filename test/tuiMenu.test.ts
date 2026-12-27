// The rest of the chat menu and the mouse: subagents, saved sessions, forks,
// files, attachments, renaming, unsent texts and the reset.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { joinTui, startTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";
import { openKeptTexts } from "../src/tui/keptText.js";
import { readForAttachment } from "../src/tui/attachmentFile.js";

/** A question ignores answers this long after it appears. */
const pastGuard = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 450));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function until(right: () => boolean): Promise<void> {
  for (let tries = 0; !right(); tries++) {
    assert.ok(tries < 200, "it did not happen in time");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

describe("terminal client: menu and mouse", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await tui?.quit();
    tui = undefined;
    await server.dispose();
  });

  async function open(options: Parameters<typeof joinTui>[1] = {}, agentEnv: Record<string, string> = {}): Promise<VirtualTerminal> {
    server = await startTuiServer(undefined, agentEnv);
    tui = joinTui(server, { rows: 30, ...options });
    await tui.terminal.waitForText("Connected");
    return tui.terminal;
  }

  /** Everything with the mouse. */
  async function start(terminal: VirtualTerminal, consented = false): Promise<void> {
    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Scripted/);
    await terminal.click("Scripted");
    if (!consented) {
      await terminal.waitForText("Allow and start");
      await pastGuard();
      await terminal.click("Allow and start");
    }
    await terminal.waitForText(/Ready \|/);
  }

  function say(terminal: VirtualTerminal, text: string): void {
    terminal.type(text);
    terminal.press(KEYS.enter);
  }

  async function menu(terminal: VirtualTerminal, ...path: string[]): Promise<void> {
    await terminal.click("F5 menu");
    for (const entry of path) {
      await terminal.waitForText(entry);
      await terminal.click(entry);
    }
  }

  it("starts and uses a chat with the mouse, and typing goes to the message box after a click in the list", async () => {
    const terminal = await open();
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    await terminal.click("Conversation 1  ");
    say(terminal, "again");
    await terminal.waitForText("Answer to: again");
  });

  it("continues in the browser: the link names the chat and signs one browser in", async () => {
    const terminal = await open();
    await start(terminal);
    await menu(terminal, "Server & agent setup", "Continue in the browser");
    const page = await terminal.waitForText("Copy the link");
    assert.match(page, /works only on the computer/);
    const shown = /\x1b\]8;[^;]*;(http[^\x07\x1b]+)/.exec(terminal.written())![1]!;
    await pastGuard();
    assert.doesNotMatch(page, /stops when you quit/, "this client joined the server");
    await terminal.click("Copy the link");
    await terminal.waitForText("Copied, if your terminal allows it.");
    const copied = /\x1b\]52;c;([^\x07]+)\x07/.exec(terminal.written())![1]!;
    assert.equal(Buffer.from(copied, "base64").toString("utf8"), shown, "the link on the screen is the whole address");
    const url = new URL(shown);
    assert.equal(url.origin, server.origin);
    assert.equal(url.searchParams.get("project"), server.projectId);
    assert.ok(url.searchParams.get("chat"));
    const signIn = (): Promise<Response> => fetch(`${server.origin}/api/session`, {
      method: "POST", headers: { origin: server.origin, "content-type": "application/json" }, body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal((await signIn()).status, 200);
    assert.equal((await signIn()).status, 401);
  });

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
    await terminal.waitForText("Stop this subagent?");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Go to: Conversation 1");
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
    await terminal.waitForText("Conversation 1");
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
    await terminal.waitForText(/\n[ *]+Conversation 2/);
    await terminal.click("Conversation 2  ");
    await terminal.waitForText("from the browser");
    terminal.press(KEYS.f7);
    await terminal.waitForText(/> Conversation 1/);
  });

  it("opens a saved session, forks at an answer and goes back before a message", async () => {
    const terminal = await open({}, { V2_AGENT_FORK: "1" });
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    await menu(terminal, "Project", "Saved sessions", "+ Scripted", "V2 Earlier", "Open this session");
    await terminal.waitForText("Replayed answer");
    await terminal.waitForText(/Ready \|/);
    await menu(terminal, "This chat", "Fork or go back at a message");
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
    await terminal.waitForText(/Ready \|/);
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
    await terminal.waitForText(/\n[> *]+Conversation 1[^\n]*\n +Scripted[\s\S]*\n[> *]+(Conversation 1|Conversation 2|Fork)[^\n]*\n +Scripted/);
  });

  it("shows a project file, scrolls it and hands it to the editor", async () => {
    const edited: string[] = [];
    const terminal = await open({ editFile: async path => { edited.push(path); } });
    await mkdir(join(server.projectDir, "docs"));
    const file = join(server.projectDir, "docs", "notes.md");
    await writeFile(file, Array.from({ length: 80 }, (_, line) => `line ${line + 1}\x1b]0;evil\x07`).join("\n"));
    await menu(terminal, "Project", "Project files", "docs/", "notes.md");
    await terminal.waitForText(/1 line 1/);
    terminal.press(KEYS.end);
    await terminal.waitForText("80 line 80");
    assert.doesNotMatch(terminal.written(), /\x1b\]0;evil/);
    terminal.press("e");
    await terminal.waitForNoText("80 line 80");
    await terminal.waitForText("Connected");
    assert.deepEqual(edited, [file]);
    terminal.press(KEYS.f1);
    await terminal.waitForText("F5");
  });

  it("attaches a file by path and the clipboard image, sends them and removes one", async () => {
    const terminal = await open({ readClipboardImage: async () => PNG });
    await writeFile(join(server.projectDir, "facts.txt"), "some facts");
    await start(terminal);
    await menu(terminal, "Write & read", "Attach files…", "Attach a file by its path");
    await terminal.waitForText("Path (relative");
    terminal.type("facts.txt");
    await pastGuard();
    await terminal.click("  Attach ");
    await terminal.waitForText("Files: facts.txt");
    terminal.press("\x16");
    await terminal.waitForText(/Files: facts\.txt, clipboard\.png/);
    await menu(terminal, "Write & read", "Attach files…", "Remove: clipboard.png");
    await terminal.waitForNoText("Remove: clipboard.png");
    terminal.press(KEYS.escape);
    terminal.press(KEYS.escape);
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Menu ");
    say(terminal, "read this");
    await terminal.waitForText("Answer to: read this");
    await terminal.waitForNoText("Files: facts.txt");
  });

  it("takes the clipboard image from the terminal where no desktop is", async () => {
    const terminal = await open();
    await start(terminal);
    // The agent names what it takes a moment after the start.
    for (let tries = 0; tries < 100 && !terminal.written().includes("\x1b[?5522$p"); tries++) {
      terminal.press("\x16");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    terminal.press("\x1b[?5522;2$y");
    const request = /\x1b\]5522;type=read:id=([\w-]+):/;
    for (let tries = 0; tries < 100 && !request.test(terminal.written()); tries++) await new Promise(resolve => setTimeout(resolve, 10));
    const id = request.exec(terminal.written())?.[1];
    assert.ok(id);
    await terminal.waitForText("Waiting for the terminal");
    for (const packet of ["status=OK", `status=DATA:mime=${Buffer.from("image/png").toString("base64")};${PNG.toString("base64")}`, "status=DONE"]) {
      terminal.press(`\x1b]5522;type=read:id=${id}:${packet}\x1b\\`);
    }
    await terminal.waitForText("Files: clipboard.png");
    await terminal.waitForNoText("Waiting for the terminal");
  });

  it("does not attach the clipboard image to a chat that was opened while it was read", async () => {
    let deliver: ((image: Buffer) => void) | undefined;
    const terminal = await open({ readClipboardImage: () => new Promise(resolve => { deliver = resolve; }) });
    await start(terminal);
    terminal.type("first chat");
    await terminal.waitForText("first chat");
    // The agent names what it takes a moment after the start.
    for (let tries = 0; tries < 100 && deliver === undefined; tries++) {
      terminal.press("\x16");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(deliver, `the clipboard is read; got ${await terminal.text()}`);
    await start(terminal, true);
    await terminal.waitForNoText("first chat");
    deliver(PNG);
    await terminal.waitForText("Not attached: you left the chat");
    assert.doesNotMatch(await terminal.text(), /Files: clipboard/);
  });

  it("Ctrl+C in a subagent's view keeps the unsent text of its chat", async () => {
    const terminal = await open();
    await start(terminal);
    say(terminal, "subagents-hold");
    await terminal.waitForText(/Researcher +Running/);
    terminal.type("half a thought");
    await terminal.waitForText("half a thought");
    await terminal.click("* Researcher");
    await terminal.waitForText("child working");
    terminal.press(KEYS.ctrlC);
    await terminal.waitForText("Press Ctrl+C again");
    terminal.press(KEYS.escape);
    await terminal.waitForText("half a thought");
  });

  it("shows the agents above the chats: sessions, a new chat, hiding, and borders to drag", async () => {
    server = await startTuiServer();
    const viewSettingsPath = join(server.runtime.root, "kept", "tui-view.json");
    const join1 = (): VirtualTerminal => { tui = joinTui(server, { rows: 30, columns: 120, viewSettingsPath }); return tui.terminal; };
    const terminal = join1();
    await terminal.waitForText(/^project-\S+ ▾[^\n]*\nAgents[\s\S]*\+ Scripted[\s\S]*\nChats/);
    await start(terminal);
    await terminal.click("+ Scripted");
    await terminal.waitForText("New chat…");
    await terminal.waitForText("V2 Earlier");
    await terminal.click("V2 Earlier");
    await terminal.waitForText("Replayed answer");
    await terminal.click("New chat…");
    await terminal.waitForText(/> [* ]*Conversation 3/);
    await terminal.waitForText(/Ready \|/);

    const drag = (from: readonly [number, number], to: readonly [number, number]): void => {
      terminal.press(`\x1b[<0;${from[0] + 1};${from[1] + 1}M`);
      terminal.press(`\x1b[<32;${to[0] + 1};${to[1] + 1}M`);
      terminal.press(`\x1b[<0;${to[0] + 1};${to[1] + 1}m`);
    };
    const border = async (): Promise<number> => (await terminal.screen())[1]!.indexOf("│");
    const chatsAt = async (): Promise<number> => (await terminal.screen()).findIndex(row => row.startsWith("Chats"));
    const settles = async (read: () => Promise<number>, wanted: number): Promise<void> => {
      for (let tries = 0; tries < 60 && await read() !== wanted; tries++) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(await read(), wanted);
    };
    await settles(border, 33);
    drag([33, 5], [50, 6]);
    await settles(border, 50);
    drag([5, await chatsAt() - 1], [9, 12]);
    await settles(chatsAt, 13);
    // Neither border leaves the other side without room.
    drag([50, 5], [119, 5]);
    await settles(border, 78);
    drag([78, 5], [50, 5]);
    await settles(border, 50);

    terminal.press("\x1b[19~"); // F8
    await terminal.waitForNoText("+ Echo");
    await settles(chatsAt, 1);
    await tui!.quit();
    const again = join1();
    await again.waitForText(/\nChats/);
    assert.equal((await again.screen())[1]!.indexOf("│"), 50);
    await again.click("F8 agents");
    await again.waitForText(/^project-\S+ ▾[^\n]*\nAgents[\s\S]*\nChats/);
    assert.equal((await again.screen()).findIndex(row => row.startsWith("Chats")), 13);
  });

  it("says why an agent did not start, with its own output", async () => {
    server = await startTuiServer(undefined, {}, { broken: { command: process.execPath, args: ["-e", "console.error('boom: no key'); process.exit(3)"], displayName: "Broken" } });
    tui = joinTui(server, { rows: 30 });
    const { terminal } = tui;
    await terminal.waitForText("Connected");
    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Broken/);
    await terminal.click("Broken");
    await terminal.waitForText("Allow and start");
    await pastGuard();
    await terminal.click("Allow and start");
    const screen = await terminal.waitForText("The chat was not started");
    assert.match(screen, /Launch failed/);
    assert.match(screen, /boom: no key/);
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("The chat was not started");
    await start(terminal);
  });

  it("returns to the place where the user was reading, per chat", async () => {
    const terminal = await open();
    await server.startChat(Array.from({ length: 60 }, (_, line) => `first ${line}`).join("\n\n"));
    await terminal.waitForText(/\n[ *]+Conversation 1/);
    await terminal.click("Conversation 1  ");
    await terminal.waitForText("first 59");
    terminal.press(KEYS.pageUp);
    terminal.press(KEYS.pageUp);
    const before = await terminal.waitForText("Scrolled (End: newest)");
    const top = /first \d+/.exec(before)![0];
    await start(terminal);
    await terminal.click("Conversation 1  ");
    const after = await terminal.waitForText("Scrolled (End: newest)");
    assert.equal(/first \d+/.exec(after)![0], top);
    terminal.press(KEYS.end);
    await terminal.waitForText("first 59");
    await terminal.click("Conversation 2  ");
    await terminal.waitForText("Scripted |");
    await terminal.click("Conversation 1  ");
    await terminal.waitForText("first 59");
  });

  it("finds a chat by its agent, and filters a menu by letters", async () => {
    const terminal = await open({ rows: 34 });
    await start(terminal);
    await server.startChat("from the browser");
    await terminal.waitForText(/\n[ *]+Conversation 2/);
    terminal.press(KEYS.f9);
    await terminal.waitForText("Find a chat");
    terminal.type("echo");
    await terminal.waitForText("Filter: echo");
    terminal.press(KEYS.enter);
    await terminal.waitForText("from the browser");
    terminal.press(KEYS.f9);
    await terminal.waitForText("Find a chat");
    terminal.type("nothing like it");
    await terminal.waitForText("No entry has these words.");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Find a chat");
    terminal.press(KEYS.f5);
    await terminal.waitForText("Server & agent setup");
    terminal.type("tool dis");
    await terminal.waitForNoText("Server & agent setup");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Tool calls in every chat");
  });

  it("copies answers, code and tool texts, by click and from the menu", async () => {
    const terminal = await open();
    const copied = (text: string): boolean => terminal.written().includes(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
    const message = "Look:\n\n```ts\nconst a = 1;\n```";
    await server.startChat(message);
    await terminal.waitForText(/\n[ *]+Conversation 1/);
    await terminal.click("Conversation 1  ");
    await terminal.waitForText("Agent  copy");
    await terminal.waitForText(/const a = 1;[^`]*```/); // the whole answer
    await terminal.click("copy");
    await terminal.waitForText("Copied, if your terminal allows it.");
    assert.ok(copied(message));
    await menu(terminal, "Write & read", "Copy from this chat", "Code (ts): const a = 1;");
    await terminal.waitForNoText("Copy from this chat");
    assert.ok(copied("const a = 1;"));
  });

  it("marks a model as a favourite and lists it first", async () => {
    const terminal = await open({}, { SMOKE_OPTIONS: "1" });
    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Smoke/);
    await terminal.click("Smoke");
    await terminal.waitForText("Allow and start");
    await pastGuard();
    await terminal.click("Allow and start");
    await terminal.waitForText(/Ready \|/);
    say(terminal, "hello");
    await terminal.waitForText("Smoke stream 2.");
    await menu(terminal, "This chat", "Session options…");
    await terminal.waitForText("Model");
    await terminal.click("Model One ▾");
    await terminal.waitForText(/Model One[\s\S]*Model Two/);
    terminal.press(KEYS.down);
    terminal.press(KEYS.down);
    terminal.press(KEYS.ctrlF);
    await terminal.waitForText(/Model Two.*★[\s\S]*Model One.*☆/);
    await terminal.click("★");
    await terminal.waitForText(/Model One.*☆[\s\S]*Model Two.*☆/);
  });

  it("shows, folds and hides tool calls as chosen, and remembers it", async () => {
    const viewSettingsPath = join(await mkdtemp(join(tmpdir(), "tui-view-")), "tui-view.json");
    const terminal = await open({ viewSettingsPath });
    await start(terminal);
    say(terminal, "diffs");
    await terminal.waitForText("3 changed files");
    await menu(terminal, "Display", "Display of tool calls", "Hide");
    await terminal.waitForNoText("3 changed files");
    await menu(terminal, "Display", "Display of tool calls", "Show");
    await terminal.waitForText('"debug": true');
    await tui!.quit();
    assert.equal((JSON.parse(await readFile(viewSettingsPath, "utf8")) as { toolMode?: string }).toolMode, "show");
    await rm(dirname(viewSettingsPath), { recursive: true });
  });

  it("starts a chat in another directory, and Esc keeps the project", async () => {
    const terminal = await open();
    await terminal.click("F4 new");
    await terminal.waitForText("In another project or directory");
    await terminal.click("In another project");
    await terminal.waitForText("Choose a project");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Connected");
    const other = join(server.projectDir, "other-place");
    await mkdir(other);
    await terminal.click("F4 new");
    await terminal.waitForText("In another project or directory");
    await terminal.click("In another project");
    await terminal.waitForText("Open another directory");
    await terminal.click("Open another directory");
    await terminal.waitForText("Absolute path");
    terminal.type(other);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Start a new chat with");
    assert.match(await terminal.waitForText("Scripted"), /other-place/);
  });

  it("reviews the changed files one after the other", async () => {
    const terminal = await open();
    await start(terminal);
    say(terminal, "diffs");
    await terminal.waitForText("3 changed files");
    await menu(terminal, "Project", "Review changes");
    assert.match(await terminal.waitForText("Changes in this chat"), /3 files \+1 -1/);
    terminal.press(KEYS.enter);
    await terminal.waitForText("1/3 ");
    await terminal.waitForText('"debug": true');
    terminal.type("n");
    await terminal.waitForText("2/3 ");
    terminal.type("p");
    await terminal.waitForText("1/3 ");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Changes in this chat");
  });

  it("names what cannot be attached", async () => {
    const terminal = await open();
    await start(terminal);
    await menu(terminal, "Write & read", "Attach files…", "Attach a file by its path");
    await terminal.waitForText("Path (relative");
    terminal.type("missing.txt");
    await pastGuard();
    await terminal.click("  Attach ");
    await terminal.waitForText("Not attached: there is no such file.");
    await assert.rejects(readForAttachment(".", server.projectDir), /not a file|directory/);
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
    await terminal.waitForText(/> \* Conversation 1 renamed/);
  });

  it("keeps the unsent text of a stopped chat and of a quit client, and puts it back", async () => {
    server = await startTuiServer();
    const keptTextsPath = join(server.runtime.root, "kept", "tui-unsent.json");
    const join1 = (): VirtualTerminal => { tui = joinTui(server, { rows: 30, keptTextsPath }); return tui.terminal; };
    let terminal = join1();
    await terminal.waitForText("Connected");
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    terminal.type("written before the stop");
    await menu(terminal, "This chat", "Stop and close this chat");
    await terminal.waitForText("Stop this conversation?");
    terminal.press(KEYS.tab);
    await pastGuard();
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForText("unsent text is kept");
    await terminal.waitForNoText("Ready |");
    await start(terminal, true);
    terminal.type("written before the quit");
    await terminal.waitForText("written before the quit");
    await tui!.quit();
    assert.equal((await stat(keptTextsPath)).mode & 0o777, 0o600);
    assert.match(await readFile(keptTextsPath, "utf8"), /before the stop[\s\S]*before the quit/);

    terminal = join1();
    await terminal.waitForText("2 unsent texts");
    await start(terminal, true);
    await menu(terminal, "Write & read", "Unsent texts…", "written before the stop");
    await terminal.waitForText("Put it into the message box");
    await pastGuard();
    await terminal.click("Put it into the message box");
    await terminal.waitForText(/─\n.*written before the stop\s*\n.*─/);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Answer to: written before the stop");
  });

  it("does not reset without the exact phrase", async () => {
    const terminal = await open();
    await menu(terminal, "Server & agent setup", "Reset settings and state");
    await terminal.waitForText("To confirm, type");
    terminal.type("yes");
    await pastGuard();
    await terminal.click("  Reset settings and state");
    await terminal.waitForText("Nothing was reset.");
    assert.match(await terminal.text(), /Connected/);
  });

  it("two clients do not lose each other's kept texts", async () => {
    server = await startTuiServer();
    const path = join(server.runtime.root, "unsent.json");
    const [one, two] = await Promise.all([openKeptTexts(path), openKeptTexts(path)]);
    one.keep({ project: "/p", title: "A", text: "first" });
    await one.saved();
    two.keep({ project: "/p", title: "B", text: "second" });
    two.keep({ project: "/other", title: "C", text: "third" });
    two.keep({ project: "/p", title: "B", text: "  " });
    await two.saved();
    const later = await openKeptTexts(path);
    assert.deepEqual(later.list("/p").map(kept => kept.text), ["second", "first"]);
    later.remove(later.list("/p")[0]!.id);
    await later.saved();
    assert.deepEqual((await openKeptTexts(path)).list("/p").map(kept => kept.text), ["first"]);
    await writeFile(path, "{ broken");
    const errors: unknown[] = [];
    assert.deepEqual((await openKeptTexts(path, error => errors.push(error))).list("/p"), []);
    assert.equal(errors.length, 1);
  });
});
