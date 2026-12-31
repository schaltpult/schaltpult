// "This chat" in the terminal client: beside the conversation, or in a window.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { joinTui, openTui, pastGuard, startChatFromMenu, startTuiServer, typeAndSend, type RunningTui, type TuiServer, disposeTui, replaceTuiServer, READY } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";
import { waitForAsync } from "./support/waitFor.js";
import { delay } from "./support/ticks.js";

const ALT_I = "\x1bi";
const F10 = "\x1b[21~";
describe("terminal client: this chat", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function open(columns: number, more: Parameters<typeof openTui>[1] = {}): Promise<VirtualTerminal> {
    server = await startTuiServer();
    tui = await openTui(server, { rows: 30, columns, ...more });
    const { terminal } = tui;
    await startChatFromMenu(terminal, "Scripted", { consent: "click" });
    return terminal;
  }

  const say = typeAndSend;

  const sidebarText = async (terminal: VirtualTerminal): Promise<string> => {
    const lines = await terminal.screen();
    return lines.map(line => {
      const at = line.lastIndexOf("│");
      return at === -1 ? "" : line.slice(at + 1);
    }).join("\n");
  };

  const drag = (terminal: VirtualTerminal, from: number, to: number): void => {
    for (const [code, x, end] of [[0, from, "M"], [32, to, "M"], [0, to, "m"]] as const) terminal.press(`\x1b[<${code};${x + 1};10${end}`);
  };

  it("comes by itself with background work, and stops it", async () => {
    const terminal = await open(160);
    assert.doesNotMatch(await terminal.text(), /Running +\d/, "nothing to follow yet");
    say(terminal, "please background-list");
    const screen = await terminal.waitForText(/│ ▾ Running +2/);
    assert.match(screen, /│ npm run dev +Stop/);
    assert.match(screen, /│ Terminal · /);
    await terminal.click("npm run dev  ");
    await pastGuard();
    const lines = (await terminal.text()).split("\n");
    const row = lines.findIndex(line => /│ npm run dev +Stop/.test(line));
    const x = lines[row]!.lastIndexOf("Stop");
    for (const end of ["M", "m"]) terminal.press(`\x1b[<0;${x + 1};${row + 1}${end}`);
    await terminal.waitForText(/│ ▾ Running +1/);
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
      await waitForAsync(async () => await edge() === before - 10, "the sidebar to resize",
        { timeoutMs: 5_000, intervalMs: 20 });
      assert.equal(await edge(), before - 10);
      terminal.press(F10);
      await terminal.waitForNoText("The agent has reported");
      say(terminal, "please plans");
      await terminal.waitForText("- markdown plan");
      assert.doesNotMatch(await terminal.text(), /│.*│ ▾ Plan/, "the user closed it");
      terminal.press(ALT_I);
      await terminal.waitForText(/│.*│ ▾ Plan[\s\S]*│.*│ Notes/);
      await tui!.quit();
      const saved = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      assert.equal(saved.sidebar, undefined, "it comes by itself again");
      assert.equal(saved.sidebarWidth, 44);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });


  it("folds with the mouse, keeps all folded across a restart, and ignores absent sections", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tui-sidebar-folds-"));
    try {
      const path = join(dir, "tui-view.json");
      const terminal = await open(160, { viewSettingsPath: path });
      terminal.press(ALT_I);
      await terminal.waitForText("The agent has reported no context");
      assert.doesNotMatch(await sidebarText(terminal), /[▾▸] (Context|Plan usage|Queued|Plan|Running)/);

      say(terminal, "please plans");
      await terminal.waitForText("- markdown plan");
      await waitForAsync(async () => {
        const text = await sidebarText(terminal);
        return text.includes("▾ Plan") && text.includes("Notes");
      }, "the plan section", { timeoutMs: 8_000, intervalMs: 50 });
      say(terminal, "please background-list");
      await terminal.waitForText("The dev server is up.");
      await waitForAsync(async () => {
        const text = await sidebarText(terminal);
        return text.includes("▾ Running") && text.includes("npm run dev");
      }, "the running section", { timeoutMs: 8_000, intervalMs: 50 });

      await terminal.click("▾ Plan");
      await waitForAsync(async () => {
        const text = await sidebarText(terminal);
        return text.includes("▸ Plan") && !text.includes("Notes");
      }, "the folded plan", { timeoutMs: 5_000, intervalMs: 50 });
      await terminal.click("▾ Running");
      await waitForAsync(async () => {
        const text = await sidebarText(terminal);
        return text.includes("▸ Running") && !text.includes("npm run dev");
      }, "the folded running section", { timeoutMs: 5_000, intervalMs: 50 });

      await tui!.quit();
      assert.deepEqual((JSON.parse(await readFile(path, "utf8")) as { folds?: string[] }).folds, ["plan", "running"]);

      tui = joinTui(server, { rows: 30, columns: 160, viewSettingsPath: path });
      const again = tui.terminal;
      await again.waitForText("Connected");
      await again.waitForText(/Chat 1/);
      await again.click("Chat 1  ");
      await waitForAsync(async () => {
        const text = await sidebarText(again);
        return text.includes("▸ Plan") && text.includes("▸ Running");
      }, "the stored folds", { timeoutMs: 8_000, intervalMs: 50 });
      assert.ok(!(await sidebarText(again)).includes("Notes"));
      assert.ok(!(await sidebarText(again)).includes("npm run dev"));

      await again.click("▸ Plan");
      await waitForAsync(async () => (await sidebarText(again)).includes("▾ Plan"), "the unfolded plan",
        { timeoutMs: 5_000, intervalMs: 50 });
      await again.click("▸ Running");
      await waitForAsync(async () => {
        const text = await sidebarText(again);
        return text.includes("▾ Running") && text.includes("npm run dev");
      }, "the unfolded running section", { timeoutMs: 5_000, intervalMs: 50 });
      await tui!.quit();
      assert.equal("folds" in (JSON.parse(await readFile(path, "utf8")) as object), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("folds from the keyboard in the narrow window, keeping the selection on the heading", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tui-sidebar-keys-"));
    try {
      const path = join(dir, "tui-view.json");
      const terminal = await open(120, { viewSettingsPath: path });
      say(terminal, "please plans");
      await terminal.waitForText("- markdown plan");
      say(terminal, "please background-list");
      await terminal.waitForText("The dev server is up.");
      terminal.press(ALT_I);
      await terminal.waitForText("▾ Plan");
      await terminal.waitForText("▾ Running");
      // Down selects the first foldable heading; Enter toggles it.
      terminal.press(KEYS.down);
      terminal.press(KEYS.enter);
      await terminal.waitForText("▸ Plan");
      terminal.press(KEYS.down);
      terminal.press(KEYS.enter);
      await terminal.waitForText("▸ Running");
      // The selection stayed on the Running heading: Enter unfolds it again.
      terminal.press(KEYS.enter);
      await terminal.waitForText("▾ Running");
      await tui!.quit();
      assert.deepEqual((JSON.parse(await readFile(path, "utf8")) as { folds?: string[] }).folds, ["plan"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("shows a held message once above the message box while Queued is folded, with working buttons", async () => {
    server = await startTuiServer();
    tui = await openTui(server, { rows: 30, columns: 160 });
    const terminal = tui.terminal;
    const chatId = await server.startChat("hello");
    await terminal.waitForText(/Chat 1/);
    await terminal.click("Chat 1  ");
    await terminal.waitForText(READY);
    server.browser.send({
      command: "chat/send", projectId: server.projectId, chatId, text: "held later",
      sendAt: Date.now() - 3_600_000,
    });
    await terminal.waitForText("Not sent");
    terminal.press(ALT_I);
    await waitForAsync(async () => (await sidebarText(terminal)).includes("▾ Queued"), "the queued section",
      { timeoutMs: 5_000, intervalMs: 50 });
    assert.equal((await terminal.text()).split("held later").length - 1, 1, "listed once while expanded");

    await terminal.click("▾ Queued");
    await waitForAsync(async () => {
      const text = await sidebarText(terminal);
      return text.includes("▸ Queued") && text.includes("Held") && !text.includes("held later");
    }, "the folded queued section", { timeoutMs: 5_000, intervalMs: 50 });
    await terminal.waitForText("held later");
    const screen = await terminal.text();
    assert.equal(screen.split("held later").length - 1, 1, "listed once above the message box");
    assert.match(screen, /Send now\s+Edit\s+Remove/);
    await terminal.click("Remove");
    await waitForAsync(async () => !(await terminal.text()).includes("held later"), "the removed held message",
      { timeoutMs: 5_000, intervalMs: 50 });
    await waitForAsync(async () => !(await sidebarText(terminal)).includes("▸ Queued"), "the empty queued section",
      { timeoutMs: 5_000, intervalMs: 50 });
  });

  it("shows the chat rows in the narrow Chats window even when the chats are folded in the wide layout", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tui-chats-fold-"));
    try {
      const path = join(dir, "tui-view.json");
      const terminal = await open(120, { viewSettingsPath: path });
      await terminal.waitForText("▾ Chats");
      terminal.press(KEYS.f2);
      terminal.press(KEYS.up);
      terminal.press(KEYS.enter);
      await terminal.waitForText("▸ Chats");
      await waitForAsync(async () => {
        try {
          return (JSON.parse(await readFile(path, "utf8")) as { folds?: string[] }).folds?.includes("chats") === true;
        } catch { return false; }
      }, "the stored chats fold", { timeoutMs: 3_000, intervalMs: 25 });

      terminal.resize(80, 30);
      await terminal.waitForNoText("▸ Chats");
      terminal.press(KEYS.f2);
      await terminal.waitForText("Chats (F9: find)");
      await terminal.waitForText("Enter: open");
      await terminal.waitForText(/Chat 1/);
      assert.doesNotMatch(await terminal.text(), /[▾▸] Chats/, "the window has no foldable heading");

      // Without a heading, Up stays on the first row and Enter opens it.
      terminal.press(KEYS.up);
      terminal.press(KEYS.enter);
      await terminal.waitForNoText("Enter: open");
      await terminal.waitForNoText("Chats (F9: find)");
      await tui!.quit();
      assert.deepEqual((JSON.parse(await readFile(path, "utf8")) as { folds?: string[] }).folds, ["chats"], "the fold is kept; only the window ignores it");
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
    // First the foldable Running heading, then the subagent's entry.
    terminal.press(KEYS.down);
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForText("child working");
    await terminal.waitForNoText("Subagent · Running");
  });

  it("lists the uncommitted changes and opens the diff of one over the list", async () => {
    server = await startTuiServer();
    const git = (...args: string[]): void => { execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", server.projectDir, ...args], { stdio: "ignore" }); };
    git("init", "-q", "-b", "trunk");
    await writeFile(join(server.projectDir, "a.txt"), "one\ntwo\n");
    git("add", ".");
    git("commit", "-qm", "first");
    await writeFile(join(server.projectDir, "a.txt"), "one\nchanged line\n");
    tui = await openTui(server, { rows: 30, columns: 160 });
    const { terminal } = tui;
    await startChatFromMenu(terminal, "Scripted", { consent: "click" });
    await terminal.waitForText("trunk · 1 changed", 15_000);
    assert.doesNotMatch(await terminal.text(), /▾ Uncommitted changes/, "changes alone do not open it");
    terminal.press(ALT_I);
    await terminal.waitForText(/▾ Uncommitted changes +1 changed/);
    await terminal.click("M a.txt");
    await terminal.waitForText("+ changed line");
    terminal.press(KEYS.escape);
    await terminal.waitForText("a.txt  (Modified)");
  });
});
