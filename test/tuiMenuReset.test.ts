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

  it("keeps the unsent text of a stopped chat and of a quit client, and puts it back", async () => {
    server = await startTuiServer();
    const keptTextsPath = join(server.runtime.root, "kept", "tui-unsent.json");
    const join1 = (): VirtualTerminal => { tui = joinTui(server, { rows: 30, keptTextsPath }); return tui.terminal; };
    let terminal = join1();
    await terminal.waitForText(CONNECTED);
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    terminal.type("written before the stop");
    await menu(terminal, "This chat", "Stop and close this chat");
    assert.equal(promptTitle(await terminal.waitForText("Stop and close this chat?")), "Stop and close this chat?");
    terminal.press(KEYS.tab);
    await pastGuard();
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForText("unsent text is kept");
    await terminal.waitForNoText(READY);
    await start(terminal, true);
    terminal.type("written before the quit");
    await terminal.waitForText("written before the quit");
    await tui!.quit();
    assert.equal((await stat(keptTextsPath)).mode & 0o777, 0o600);
    assert.match(await readFile(keptTextsPath, "utf8"), /before the stop[\s\S]*before the quit/);

    terminal = join1();
    await terminal.waitForText("2 unsent texts");
    await start(terminal, true);
    await menu(terminal, "Write & read", "Unsent texts", "written before the stop");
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
