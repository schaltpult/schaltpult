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

  it("starts and uses a chat with the mouse, and typing goes to the message box after a click in the list", async () => {
    const terminal = await open();
    await start(terminal);
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    await terminal.click("Chat 1  ");
    say(terminal, "again");
    await terminal.waitForText("Answer to: again");
  });

  it("continues in the browser: the link names the chat and signs one browser in", async () => {
    const terminal = await open();
    await start(terminal);
    await menu(terminal, "Server & agent setup", "Continue in the browser");
    const page = await terminal.waitForText("Copy the link");
    assert.match(page, /works only on the computer/);
    assert.match(page, /Most terminals need Shift or Ctrl with a click on a link/);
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

  it("shows a project file, scrolls it and hands it to the editor", async () => {
    const edited: string[] = [];
    const terminal = await open({ editFile: async path => { edited.push(path); } });
    await mkdir(join(server.projectDir, "docs"));
    const file = join(server.projectDir, "docs", "notes.md");
    await writeFile(file, Array.from({ length: 80 }, (_, line) => `line ${line + 1}\x1b]0;evil\x07`).join("\n"));
    await menu(terminal, "Project", "Files", "docs/", "notes.md");
    await terminal.waitForText(/1 line 1/);
    terminal.press(KEYS.end);
    await terminal.waitForText("80 line 80");
    assert.doesNotMatch(terminal.written(), /\x1b\]0;evil/);
    terminal.press("e");
    await terminal.waitForNoText("80 line 80");
    await terminal.waitForText(CONNECTED);
    assert.deepEqual(edited, [file]);
    terminal.press(KEYS.f1);
    await terminal.waitForText("F5");
  });

  it("shows the agents above the chats: sessions, a new chat, hiding, and borders to drag", async () => {
    server = await startTuiServer();
    const viewSettingsPath = join(server.runtime.root, "kept", "tui-view.json");
    const join1 = (): VirtualTerminal => { tui = joinTui(server, { rows: 30, columns: 120, viewSettingsPath }); return tui.terminal; };
    const terminal = join1();
    await terminal.waitForText(/^project-\S+ ▾[^\n]*\n▾ Agents[\s\S]*▸ Scripted[\s\S]*\n▾ Chats/);
    await start(terminal);
    await terminal.click("▸ Scripted");
    await terminal.waitForText("New chat");
    await terminal.waitForText("V2 Earlier");
    await terminal.click("V2 Earlier");
    await terminal.waitForText("Replayed answer");
    await terminal.click("New chat");
    await terminal.waitForText(/> [* ]*Chat 3/);
    await terminal.waitForText(READY);

    const drag = (from: readonly [number, number], to: readonly [number, number]): void => {
      terminal.press(`\x1b[<0;${from[0] + 1};${from[1] + 1}M`);
      terminal.press(`\x1b[<32;${to[0] + 1};${to[1] + 1}M`);
      terminal.press(`\x1b[<0;${to[0] + 1};${to[1] + 1}m`);
    };
    const border = async (): Promise<number> => (await terminal.screen())[1]!.indexOf("│");
    const chatsAt = async (): Promise<number> => (await terminal.screen()).findIndex(row => row.startsWith("▾ Chats"));
    const settles = async (read: () => Promise<number>, wanted: number): Promise<void> => {
      await waitForAsync(async () => await read() === wanted, `the layout value ${wanted}`, { timeoutMs: 1_500, intervalMs: 25 });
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
    await terminal.waitForNoText("▸ Echo");
    await settles(chatsAt, 1);
    await tui!.quit();
    const again = join1();
    await again.waitForText(/\n▾ Chats/);
    assert.equal((await again.screen())[1]!.indexOf("│"), 50);
    await again.click("F8 agents");
    await again.waitForText(/^project-\S+ ▾[^\n]*\n▾ Agents[\s\S]*\n▾ Chats/);
    assert.equal((await again.screen()).findIndex(row => row.startsWith("▾ Chats")), 13);
  });

  const leftColumn = async (terminal: VirtualTerminal): Promise<string[]> => (await terminal.screen()).map(row => row.slice(0, 32).trimEnd());
  const borderRow = async (terminal: VirtualTerminal): Promise<number> => (await terminal.screen()).findIndex(row => row.startsWith("─"));
  const chatsRow = async (terminal: VirtualTerminal): Promise<number> => (await terminal.screen()).findIndex(row => /^[▾▸] Chats/.test(row));
  const dragBorder = (terminal: VirtualTerminal, from: readonly [number, number], to: readonly [number, number]): void => {
    terminal.press(`\x1b[<0;${from[0] + 1};${from[1] + 1}M`);
    terminal.press(`\x1b[<32;${to[0] + 1};${to[1] + 1}M`);
    terminal.press(`\x1b[<0;${to[0] + 1};${to[1] + 1}m`);
  };
  const storedView = async (path: string): Promise<{ agentsHeight?: number; folds?: string[] }> => {
    try { return JSON.parse(await readFile(path, "utf8")) as { agentsHeight?: number; folds?: string[] }; }
    catch { return {}; }
  };

  it("folds the left panes from the keyboard, keeps the folds stored, and restores them after a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tui-left-panes-"));
    try {
      const path = join(dir, "tui-view.json");
      server = await startTuiServer();
      tui = joinTui(server, { rows: 30, columns: 120, viewSettingsPath: path });
      const terminal = tui.terminal;
      await terminal.waitForText(/^project-\S+ ▾[^\n]*\n▾ Agents[\s\S]*\n▾ Chats/);
      await start(terminal);
      await terminal.waitForText(READY);
      await terminal.waitForText(/Chat 1/);
      const beforeBorder = await borderRow(terminal);
      const beforeChats = await chatsRow(terminal);
      assert.ok(beforeBorder > 1, "the border between the panes is there");

      // F2 focuses the chats list in a wide terminal; Up reaches its heading.
      terminal.press(KEYS.f2);
      terminal.press(KEYS.up);
      terminal.press(KEYS.enter);
      await terminal.waitForText("▸ Chats");
      await waitForAsync(async () => await borderRow(terminal) === -1, "the border to go", { timeoutMs: 3_000, intervalMs: 25 });
      assert.equal(await chatsRow(terminal), 26, "the agents pane took the freed height");
      assert.ok((await leftColumn(terminal)).some(line => line.includes("▸ Scripted")), "the agents are still listed");
      assert.ok(!(await leftColumn(terminal)).some(line => line.includes("Chat 1")), "the chat rows are folded away");

      // The focus stayed on the heading: Enter unfolds the list again with its selection.
      terminal.press(KEYS.enter);
      await terminal.waitForText("▾ Chats");
      await waitForAsync(async () => await borderRow(terminal) === beforeBorder && await chatsRow(terminal) === beforeChats, "the split to return", { timeoutMs: 3_000, intervalMs: 25 });
      assert.ok((await leftColumn(terminal)).some(line => /^> .*Chat 1/.test(line)), "the selected chat is back");

      // Tab to the agents, Up to its heading, Enter folds and unfolds it.
      terminal.press(KEYS.tab);
      terminal.press(KEYS.up);
      terminal.press(KEYS.enter);
      await terminal.waitForText("▸ Agents");
      await waitForAsync(async () => await borderRow(terminal) === -1 && await chatsRow(terminal) === 2, "the agents fold", { timeoutMs: 3_000, intervalMs: 25 });
      assert.ok(!(await leftColumn(terminal)).some(line => line.includes("▸ Scripted")), "the agent rows are folded away");
      terminal.press(KEYS.enter);
      await terminal.waitForText("▾ Agents");
      await waitForAsync(async () => await borderRow(terminal) === beforeBorder && await chatsRow(terminal) === beforeChats, "the agents split", { timeoutMs: 3_000, intervalMs: 25 });

      // Fold both: their headings remain and the chat takes the rest of the column.
      terminal.press(KEYS.enter);
      await terminal.waitForText("▸ Agents");
      terminal.press(KEYS.f2);
      terminal.press(KEYS.up);
      terminal.press(KEYS.enter);
      await terminal.waitForText("▸ Chats");
      await waitForAsync(async () => {
        const left = await leftColumn(terminal);
        return left[1]?.startsWith("▸ Agents") === true && left[2]?.startsWith("▸ Chats") === true && (left[3] ?? "") === "" && await borderRow(terminal) === -1;
      }, "both panes folded", { timeoutMs: 3_000, intervalMs: 25 });
      await tui!.quit();
      assert.deepEqual((await storedView(path)).folds, ["agents", "chats"]);

      tui = joinTui(server, { rows: 30, columns: 120, viewSettingsPath: path });
      const again = tui.terminal;
      await again.waitForText("▸ Agents");
      await again.waitForText("▸ Chats");
      const left = await leftColumn(again);
      assert.ok(left[1]?.startsWith("▸ Agents") && left[2]?.startsWith("▸ Chats"), left.join("\n"));
      assert.equal(await borderRow(again), -1);
      assert.equal(await chatsRow(again), 2, "no pane is forced to fill the column");
      again.press(KEYS.f2);
      again.press(KEYS.enter);
      await again.waitForText("▾ Chats");
      await waitForAsync(async () => (await leftColumn(again)).some(line => /^> .*Chat 1/.test(line)), "the chat rows after unfolding", { timeoutMs: 3_000, intervalMs: 25 });
      assert.equal(await borderRow(again), -1, "the agents stay folded");
      await tui!.quit();
      assert.deepEqual((await storedView(path)).folds, ["agents"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("hides the border and gives the other pane the freed height, keeping the dragged agents height", async () => {
    server = await startTuiServer();
    const path = join(server.runtime.root, "kept", "tui-view.json");
    tui = joinTui(server, { rows: 30, columns: 120, viewSettingsPath: path });
    const terminal = tui.terminal;
    await terminal.waitForText(/^project-\S+ ▾[^\n]*\n▾ Agents[\s\S]*\n▾ Chats/);
    await start(terminal);
    await terminal.waitForText(READY);
    await terminal.waitForText(/Chat 1/);
    dragBorder(terminal, [5, (await chatsRow(terminal)) - 1], [5, 12]);
    await waitForAsync(async () => await chatsRow(terminal) === 13 && await borderRow(terminal) === 12, "the dragged split", { timeoutMs: 3_000, intervalMs: 25 });
    await waitForAsync(async () => (await storedView(path)).agentsHeight !== undefined, "the stored split", { timeoutMs: 3_000, intervalMs: 25 });
    const stored = (await storedView(path)).agentsHeight;

    await terminal.click("▾ Chats");
    await terminal.waitForText("▸ Chats");
    await waitForAsync(async () => await chatsRow(terminal) === 26 && await borderRow(terminal) === -1, "the chats fold", { timeoutMs: 3_000, intervalMs: 25 });
    assert.equal((await storedView(path)).agentsHeight, stored, "folding leaves the stored split alone");

    await terminal.click("▸ Chats");
    await terminal.waitForText("▾ Chats");
    await waitForAsync(async () => await chatsRow(terminal) === 13 && await borderRow(terminal) === 12, "the chats split", { timeoutMs: 3_000, intervalMs: 25 });

    await terminal.click("▾ Agents");
    await terminal.waitForText("▸ Agents");
    await waitForAsync(async () => await chatsRow(terminal) === 2 && await borderRow(terminal) === -1, "the agents fold", { timeoutMs: 3_000, intervalMs: 25 });
    assert.equal((await storedView(path)).agentsHeight, stored);

    await terminal.click("▸ Agents");
    await terminal.waitForText("▾ Agents");
    await waitForAsync(async () => await chatsRow(terminal) === 13 && await borderRow(terminal) === 12, "the agents split", { timeoutMs: 3_000, intervalMs: 25 });
    await tui!.quit();
    const saved = await storedView(path);
    assert.equal(saved.agentsHeight, stored, "the split comes back as it was");
    assert.equal(saved.folds, undefined);
  });

  it("ignores unknown stored fold ids", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tui-left-folds-"));
    try {
      const path = join(dir, "tui-view.json");
      await writeFile(path, JSON.stringify({ folds: ["bogus", "other"] }));
      server = await startTuiServer();
      tui = joinTui(server, { rows: 30, columns: 120, viewSettingsPath: path });
      const terminal = tui.terminal;
      await terminal.waitForText(/^project-\S+ ▾[^\n]*\n▾ Agents[\s\S]*▸ Scripted[\s\S]*\n▾ Chats/);
      assert.ok(await borderRow(terminal) > 1, "the border stays");
      assert.ok((await leftColumn(terminal)).some(line => line.includes("▸ Scripted")), "the agents stay");
      assert.ok((await leftColumn(terminal)).some(line => line.includes("Chats")), "the chats stay");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("hides a folded Agents pane with F8, keeps the fold while it is hidden, and restores it still folded", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tui-agents-f8-"));
    try {
      const path = join(dir, "tui-view.json");
      server = await startTuiServer();
      tui = joinTui(server, { rows: 30, columns: 120, viewSettingsPath: path });
      const terminal = tui.terminal;
      await terminal.waitForText(/^project-\S+ ▾[^\n]*\n▾ Agents[\s\S]*\n▾ Chats/);
      await terminal.click("▾ Agents");
      await terminal.waitForText("▸ Agents");
      await waitForAsync(async () => (await storedView(path)).folds?.includes("agents") === true, "the stored agents fold", { timeoutMs: 3_000, intervalMs: 25 });
      assert.equal(await borderRow(terminal), -1);

      terminal.press("\x1b[19~"); // F8
      await terminal.waitForNoText("▸ Agents");
      await waitForAsync(async () => await chatsRow(terminal) === 1, "the chats heading at the top", { timeoutMs: 3_000, intervalMs: 25 });
      assert.ok(!(await terminal.text()).includes("Agents (type to filter)"), "the whole pane is hidden, heading too");
      assert.equal(await borderRow(terminal), -1, "the hidden pane takes its border");
      assert.deepEqual((await storedView(path)).folds, ["agents"], "the fold is kept while hidden");

      terminal.press("\x1b[19~");
      await terminal.waitForText("▸ Agents");
      await waitForAsync(async () => await chatsRow(terminal) === 2, "the folded agents heading again", { timeoutMs: 3_000, intervalMs: 25 });
      assert.equal(await borderRow(terminal), -1, "still folded: the border stays hidden");
      assert.ok(!(await leftColumn(terminal)).some(line => line.includes("▸ Scripted")), "still folded: the agent rows stay away");
      assert.deepEqual((await storedView(path)).folds, ["agents"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("unfolds a folded Agents pane when letters are typed, and keeps an existing filter through folding", async () => {
    server = await startTuiServer();
    tui = joinTui(server, { rows: 30, columns: 120 });
    const terminal = tui.terminal;
    await terminal.waitForText(/^project-\S+ ▾[^\n]*\n▾ Agents[\s\S]*\n▾ Chats/);
    await start(terminal);
    await terminal.waitForText(READY);
    await terminal.waitForText(/Chat 1/);
    // F2 focuses the chats list; Tab moves on to the Agents pane.
    terminal.press(KEYS.f2);
    terminal.press(KEYS.tab);
    terminal.type("Scr");
    await terminal.waitForText("Filter: Scr");
    await terminal.waitForText("▸ Scripted");
    assert.ok(!(await leftColumn(terminal)).some(line => line.includes("Echo")), "the filter hides the other agent");
    terminal.press(KEYS.up);
    terminal.press(KEYS.enter);
    await terminal.waitForText("▸ Agents");
    assert.ok(!(await leftColumn(terminal)).some(line => line.includes("▸ Scripted")), "the filtered rows fold away");
    terminal.type("i");
    await terminal.waitForText("▾ Agents");
    await terminal.waitForText("Filter: Scri");
    await terminal.waitForText("▸ Scripted");
    assert.ok(!(await leftColumn(terminal)).some(line => line.includes("Echo")), "the filter grew with the letter");
  });

  it("returns to the place where the user was reading, per chat", async () => {
    const terminal = await open();
    await server.startChat(Array.from({ length: 60 }, (_, line) => `first ${line}`).join("\n\n"));
    await terminal.waitForText(/\n[ *]+Chat 1/);
    await terminal.click("Chat 1  ");
    await terminal.waitForText("first 59");
    terminal.press(KEYS.pageUp);
    terminal.press(KEYS.pageUp);
    const before = await terminal.waitForText("Scrolled (End: newest)");
    const top = /first \d+/.exec(before)![0];
    await start(terminal);
    await terminal.click("Chat 1  ");
    const after = await terminal.waitForText("Scrolled (End: newest)");
    assert.equal(/first \d+/.exec(after)![0], top);
    terminal.press(KEYS.end);
    await terminal.waitForText("first 59");
    await terminal.click("Chat 2  ");
    await terminal.waitForText("Scripted |");
    await terminal.click("Chat 1  ");
    await terminal.waitForText("first 59");
  });

  it("finds a chat by its agent, and filters a menu by letters", async () => {
    const terminal = await open({ rows: 34 });
    await start(terminal);
    await server.startChat("from the browser");
    await terminal.waitForText(/\n[ *]+Chat 2/);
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

  it("marks a model as a favourite and lists it first", async () => {
    const terminal = await open({}, { SMOKE_OPTIONS: "1" });
    await startChatFromMenu(terminal, "Smoke", { consent: "click" });
    say(terminal, "hello");
    await terminal.waitForText("Smoke stream 2.");
    await menu(terminal, "This chat", "Session options");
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
    await menu(terminal, "Display", "Display of tool calls…", "Hide");
    await terminal.waitForNoText("3 changed files");
    await menu(terminal, "Display", "Display of tool calls…", "Show");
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
    await terminal.waitForText(CONNECTED);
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
});
