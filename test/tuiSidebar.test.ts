// "This chat" in the terminal client: beside the conversation, or in a window.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { joinTui, startTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

const ALT_I = "\x1bi";
const F10 = "\x1b[21~";
const pastGuard = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 450));

describe("terminal client: this chat", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await tui?.quit();
    tui = undefined;
    await server.dispose();
  });

  async function open(columns: number, more: Parameters<typeof joinTui>[1] = {}): Promise<VirtualTerminal> {
    server = await startTuiServer();
    tui = joinTui(server, { rows: 30, columns, ...more });
    const { terminal } = tui;
    await terminal.waitForText("Connected");
    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Scripted/);
    await terminal.click("Scripted");
    await terminal.waitForText("Allow and start");
    await pastGuard();
    await terminal.click("Allow and start");
    await terminal.waitForText(/Ready \|/);
    return terminal;
  }

  function say(terminal: VirtualTerminal, text: string): void {
    terminal.type(text);
    terminal.press(KEYS.enter);
  }

  const drag = (terminal: VirtualTerminal, from: number, to: number): void => {
    for (const [code, x, end] of [[0, from, "M"], [32, to, "M"], [0, to, "m"]] as const) terminal.press(`\x1b[<${code};${x + 1};10${end}`);
  };

  it("comes by itself with background work, and stops it", async () => {
    const terminal = await open(160);
    assert.doesNotMatch(await terminal.text(), /Running +\d/, "nothing to follow yet");
    say(terminal, "please background-list");
    const screen = await terminal.waitForText(/│ Running +2/);
    assert.match(screen, /│ npm run dev +Stop/);
    assert.match(screen, /│ Terminal · /);
    await terminal.click("npm run dev  ");
    await pastGuard();
    const lines = (await terminal.text()).split("\n");
    const row = lines.findIndex(line => /│ npm run dev +Stop/.test(line));
    const x = lines[row]!.lastIndexOf("Stop");
    for (const end of ["M", "m"]) terminal.press(`\x1b[<0;${x + 1};${row + 1}${end}`);
    await terminal.waitForText(/│ Running +1/);
  });

  it("opens and closes with Alt+I, keeps the choice and the width", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tui-sidebar-"));
    try {
      const path = join(dir, "tui-view.json");
      const terminal = await open(160, { viewSettingsPath: path });
      await terminal.click("F5 menu");
      await terminal.click("Display");
      await terminal.click("Sidebar: context, plan, running and queued work");
      await terminal.waitForText("The agent has reported no context");
      const edge = async (): Promise<number> => (await terminal.screen())[8]!.lastIndexOf("│");
      const before = await edge();
      drag(terminal, before, before - 10);
      const deadline = Date.now() + 5_000;
      while (await edge() !== before - 10 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(await edge(), before - 10);
      terminal.press(F10);
      await terminal.waitForNoText("The agent has reported");
      say(terminal, "please plans");
      await terminal.waitForText("- markdown plan");
      assert.doesNotMatch(await terminal.text(), /│.*│ Plan/, "the user closed it");
      terminal.press(ALT_I);
      await terminal.waitForText(/│.*│ Plan[\s\S]*│.*│ Notes/);
      await tui!.quit();
      const saved = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      assert.equal(saved.sidebar, undefined, "it comes by itself again");
      assert.equal(saved.sidebarWidth, 44);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("opens over the conversation in a narrow terminal, and Enter opens a subagent", async () => {
    const terminal = await open(120);
    say(terminal, "subagents-hold");
    await terminal.waitForText(/Researcher +Running/);
    assert.doesNotMatch(await terminal.text(), /Subagent · Running/);
    terminal.press(ALT_I);
    await terminal.waitForText(/Researcher[\s\S]*Subagent · Running/);
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Subagent · Running");
    terminal.press(ALT_I);
    await terminal.waitForText("Subagent · Running");
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForText("child working");
    await terminal.waitForNoText("Subagent · Running");
  });
});
