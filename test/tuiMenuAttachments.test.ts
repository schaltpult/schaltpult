// The rest of the chat menu and the mouse: subagents, saved sessions, forks,
// files, attachments, renaming, unsent texts and the reset.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { joinTui, openTui, openTuiMenu, pastGuard, startChatFromMenu, startTuiServer, typeAndSend, type RunningTui, type TuiServer, ALLOW_AND_START, CONNECTED, READY, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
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
    await waitForAsync(() => {
      if (terminal.written().includes("\x1b[?5522$p")) return true;
      terminal.press("\x16");
      return false;
    }, "the clipboard probe", { timeoutMs: 5_000, intervalMs: 50 });
    terminal.press("\x1b[?5522;2$y");
    const request = /\x1b\]5522;type=read:id=([\w-]+):/;
    await waitForAsync(() => request.test(terminal.written()), "the clipboard request", { timeoutMs: 1_000, intervalMs: 10 });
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
    await waitForAsync(() => {
      if (deliver !== undefined) return true;
      terminal.press("\x16");
      return false;
    }, "the clipboard read", { timeoutMs: 5_000, intervalMs: 50 });
    assert.ok(deliver, `the clipboard is read; got ${await terminal.text()}`);
    await start(terminal, true);
    await terminal.waitForNoText("first chat");
    deliver(PNG);
    await terminal.waitForText("Not attached: you left the chat");
    assert.doesNotMatch(await terminal.text(), /Files: clipboard/);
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
});
