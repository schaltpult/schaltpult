// The terminal client in more than one project: leaving one and coming back.

import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { launchViaConsent, selectProjectId } from "./support/standaloneApi.js";
import { HISTORY_AGENT_DEF, joinTui, pastGuard, startTuiServer, type RunningTui, type TuiServer, CONNECTED, MENU_FILTER, READY, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
import { connectClient, type WsClient } from "./support/wsClient.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";
import { waitForAsync } from "./support/waitFor.js";
import { delay } from "./support/ticks.js";

describe("terminal client: several projects", function () {
  this.timeout(30_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;
  let other: string;

  beforeEach(async () => {
    server = await startTuiServer();
    other = join(server.runtime.root, "other-place");
    await mkdir(other);
    await selectProjectId(server.origin, server.cookie, other);
  });
  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function projects(terminal: VirtualTerminal): Promise<void> {
    terminal.press(KEYS.f4);
    await terminal.waitForText("In another project or directory");
    await terminal.click("In another project");
    await terminal.waitForText("Choose a project");
  }

  async function go(terminal: VirtualTerminal, directory: string): Promise<void> {
    await projects(terminal);
    await terminal.click(basename(directory));
    await terminal.waitForText("Start a new chat with");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Start a new chat with");
  }

  it("comes back to the same chat with its draft, and keeps no second copy of the draft", async () => {
    await server.startChat("first chat");
    await launchViaConsent(server.browser, server.projectId, "smoke", { fromPresentedChat: true });
    tui = joinTui(server, { rows: 30 });
    const { terminal } = tui;
    await terminal.waitForText(CONNECTED);
    await terminal.click("Chat 1");
    await terminal.waitForText("Ready | Echo |"); // not the chat that was shown before
    terminal.type("a draft for later");
    await terminal.waitForText("a draft for later");

    for (let round = 0; round < 3; round++) {
      await go(terminal, other);
      await terminal.waitForText("This project has no chats");
      assert.doesNotMatch(await terminal.text(), /a draft for later/);
      await go(terminal, server.projectDir);
      await terminal.waitForText("a draft for later");
      assert.match(await terminal.text(), /> .*Chat 1/);
      assert.doesNotMatch(await terminal.text(), /unsent text/);
    }
  });

  it("goes back with Esc at once and finds the draft", async () => {
    await server.startChat("only chat");
    tui = joinTui(server, { rows: 30 });
    const { terminal } = tui;
    await terminal.waitForText(CONNECTED);
    await terminal.click("Chat 1");
    await terminal.waitForText(READY);
    terminal.type("stays here");
    await terminal.waitForText("stays here");
    await projects(terminal);
    terminal.press(KEYS.escape);
    await terminal.waitForText("stays here");
    assert.doesNotMatch(await terminal.text(), /unsent text/);
  });

  /** A chat in the other project, started by a second browser tab. */
  async function chatElsewhere(agent = "smoke"): Promise<{ chatId: string; tab: WsClient; projectId: string }> {
    const projectId = await selectProjectId(server.origin, server.cookie, other);
    const tab = await connectClient(server.origin, server.cookie);
    const { chatId } = await launchViaConsent(tab, projectId, agent);
    await server.runtime.waitForChatReady(chatId);
    return { chatId, tab, projectId };
  }

  it("lists the chats of the other project, folds it, and opens one from there", async () => {
    await server.startChat("here");
    tui = joinTui(server, { rows: 30 });
    const { terminal } = tui;
    await terminal.waitForText(CONNECTED);
    await terminal.waitForText("Chat 1");
    assert.doesNotMatch((await terminal.text()).split("\n▾ Chats")[1]!, /[▾▸]/, "one project needs no header");
    const { tab, chatId, projectId } = await chatElsewhere();
    try {
      await terminal.waitForText("▾ other-place");
      tab.send({ command: "overview/rename", projectId, chatId, title: "Far away" });
      await terminal.waitForText("Far away");
      const list = await terminal.text();
      assert.match(list, /Open project, 1 chat/);
      const agentLine = (title: string): string | undefined => {
        const rows = list.split("\n▾ Chats")[1]!.split("\n").map(row => row.split("│")[0]!.trim());
        return rows[rows.findIndex(row => row.includes(title)) + 1];
      };
      assert.equal(agentLine("Chat 1"), "Echo", "the header names the folder");
      assert.equal(agentLine("Far away"), "Smoke");

      await terminal.click("▾ other-place");
      await terminal.waitForNoText("Far away");
      await terminal.waitForText("▸ other-place");
      // The finder reaches it all the same, by the name of its project.
      terminal.press(KEYS.f9);
      await terminal.waitForText("Find a chat");
      terminal.type("other-place");
      await terminal.waitForText("Far away");
      terminal.press(KEYS.enter);
      await terminal.waitForText("▾ other-place");
      await terminal.waitForText(/> +Far away/);
      await terminal.waitForText(READY);
      terminal.type("typed at once");
      await terminal.waitForText("typed at once");
    } finally {
      tab.ws.terminate();
    }
  });

  it("offers a new chat in the other project from its header", async () => {
    const { tab } = await chatElsewhere();
    try {
      tui = joinTui(server, { rows: 30 });
      const { terminal } = tui;
      await terminal.waitForText("▾ other-place");
      await terminal.click("▾ other-place"); // selects it, too
      await terminal.waitForText("▸ other-place");
      terminal.press(KEYS.ctrlF);
      await terminal.waitForText("Start a new chat with");
      terminal.press(KEYS.escape);
      await terminal.waitForText("Ready | Smoke | other-place");
    } finally {
      tab.ws.terminate();
    }
  });

  it("marks an unread chat of another project with * and clears it when read there", async () => {
    const { tab, chatId, projectId } = await chatElsewhere();
    try {
      tab.send({ command: "overview/rename", projectId, chatId, title: "Far away" });
      tui = joinTui(server, { rows: 30 });
      const { terminal } = tui;
      await terminal.waitForText(CONNECTED);
      await terminal.waitForText("Far away");
      const latestRevision = (): number => Math.max(0, ...tab.frames.flatMap(frame =>
        (frame.t === "op" || frame.t === "snapshot") && frame.chatId === chatId && typeof frame.rev === "number" ? [frame.rev] : []));
      // The launch itself appended the agent's stderr row, which is unseen output.
      tab.send({ command: "roots/ack", projectId, chatId, revision: latestRevision() });
      await waitForAsync(async () => !/\* .*Far away/.test(await terminal.text()), "the launch mark clears", 10_000);
      assert.doesNotMatch(await terminal.text(), /\* .*Far away/);

      const sendFrom = tab.frames.length;
      tab.send({ command: "chat/send", projectId, chatId, text: "hello" });
      await terminal.waitForText(/\* .*Far away/, 20_000);
      await tab.waitFor(
        frame => frame.t === "turn" && frame.chatId === chatId && frame.phase === "idle",
        "the other chat settled",
        sendFrom,
        20_000,
      );
      assert.ok(latestRevision() > 0, "the answer appended items");
      tab.send({ command: "roots/ack", projectId, chatId, revision: latestRevision() });
      await waitForAsync(async () => !/\* .*Far away/.test(await terminal.text()), "the unread mark goes away", 20_000);
    } finally {
      tab.ws.terminate();
    }
  });

  it("counts the subagents of another project, or lists them all", async () => {
    const { tab, chatId, projectId } = await chatElsewhere("scripted");
    try {
      tui = joinTui(server, { rows: 30, columns: 110 });
      const { terminal } = tui;
      await terminal.waitForText("▾ other-place");
      tab.send({ command: "chat/send", projectId, chatId, text: "subagents-hold" });
      await terminal.waitForText("1 active subagent");
      terminal.press(KEYS.f5);
      await terminal.waitForText(MENU_FILTER);
      terminal.type("terminal client");
      await terminal.waitForText("Filter: terminal client");
      terminal.press(KEYS.enter);
      await terminal.waitForText("List all active subagents");
      await terminal.click("List all active subagents");
      terminal.press(KEYS.escape);
      terminal.press(KEYS.escape);
      await terminal.waitForText("Running");
      await terminal.waitForNoText("1 active subagent");
    } finally {
      tab.ws.terminate();
    }
  });

  it("lists the agents and saved sessions of the other project, and opens one there", async () => {
    server = await replaceTuiServer(server, () => startTuiServer(undefined, {}, { history: HISTORY_AGENT_DEF }));
    other = join(server.runtime.root, "other-place");
    await mkdir(other);
    const projectId = await selectProjectId(server.origin, server.cookie, other);
    tui = joinTui(server, { rows: 40, columns: 120 });
    const { terminal } = tui;
    await terminal.waitForText("▸ other-place");
    await terminal.waitForText("▸ History");
    assert.match((await terminal.text()).split("\n▾ Chats")[0]!, /\n {2}▸ other-place[^\n]*\n {2}▾ project-\S+ +open[\s\S]*\n {4}▸ History/, `agents stand below their project, not beside the next one:\n${await terminal.text()}`);
    await terminal.click("▾ project-");
    await terminal.waitForText("▸ project-");
    await terminal.waitForNoText("▸ History");
    await terminal.click("▸ other-place");
    await terminal.waitForText("▾ other-place");
    // The open project has the same agents above the header.
    await terminal.waitForText(/other-place[\s\S]*▸ History/);
    const runtime = server.runtime.server.projects.get(projectId)!;
    assert.equal(runtime.application(), undefined);
    await terminal.click("▸ History");
    await terminal.waitForText("Grant access");
    await terminal.click("Grant access");
    await terminal.waitForText("Grant discovery access");
    await pastGuard();
    await terminal.click("Grant discovery access");
    await terminal.waitForText("History 02");
    const seen: string[] = [];
    const watch = setInterval(() => { void terminal.text().then(text => { seen.push(text); }); }, 5);
    try {
      await terminal.click("History 02");
      await terminal.waitForText("Ready | History | other-place");
    } finally {
      clearInterval(watch);
    }
    assert.ok(seen.length > 5 && seen.every(text => /^▾ Agents[^\n]*\n {2}▾ other-place[\s\S]* {6}History 02/m.test(text)), "no moment without the pane");
    assert.equal(runtime.application()!.registry.all().length, 1);
    // The pane is as it was: the same order, folds and sessions, also on the way back.
    const pane = async (): Promise<string> => (await terminal.text()).split("\n▾ Chats")[0]!;
    const kept = /\n {2}▾ other-place[\s\S]*\n {4}▾ History[\s\S]*\n {6}History 02[\s\S]*\n {6}History 01[\s\S]*\n {2}▸ project-/;
    assert.match(await pane(), kept);
    await terminal.waitForText(/^other-place ▾[\s\S]*Connected/);
    await waitForAsync(async () => kept.test(await pane()), "the kept pane to settle", { timeoutMs: 5_000, intervalMs: 25 });
    assert.match(await pane(), kept);
    await go(terminal, server.projectDir);
    await terminal.waitForText("▸ History"); // the project itself was unfolded, its agent not
    assert.match(await pane(), /\n {4}▾ History[\s\S]*\n {6}History 02[\s\S]*\n {2}▾ project-/);
    // From the message box: Tab, a few letters and Enter open a session of the other project.
    await terminal.waitForText(/^project-[\s\S]*Connected/);
    await waitForAsync(async () => {
      if ((await terminal.text()).includes("Filter: ")) return true;
      terminal.press(KEYS.tab);
      terminal.press("0");
      return false;
    }, "the filter to open", { timeoutMs: 1_500, intervalMs: 100 });
    terminal.press("1 other");
    await terminal.waitForText("Filter: 01 other");
    await terminal.waitForNoText("▸ Echo");
    assert.match(await pane(), /\n {2}▾ other-place[^\n]*\n {4}▾ History[^\n]*\n {6}History 01[^\n]*\n(?! *History| *▾)/);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/^other-place ▾[\s\S]*Filter: 01 other[\s\S]*Connected/);
    await terminal.waitForText("History 01 (open in Chat)");
    assert.equal(runtime.application()!.registry.all().length, 2);
    terminal.press(KEYS.tab); // the chat list
    await delay(50); // let the tab key settle before the next one
    terminal.press(KEYS.tab);
    await delay(50);
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Filter: ");
    await terminal.waitForText("History 02");
  });

  it("names the project, its directory and its branch at the top, and offers the others from there", async () => {
    await mkdir(join(other, ".git"));
    await writeFile(join(other, ".git", "HEAD"), "ref: refs/heads/feature/\x1b[31mtop\n");
    tui = joinTui(server, { rows: 30, columns: 120 });
    const { terminal } = tui;
    await terminal.waitForText("▸ other-place");
    assert.match((await terminal.screen())[0]!, new RegExp(`^${basename(server.projectDir)} ▾ +/`));
    terminal.press(KEYS.f3);
    await terminal.waitForText("Another directory…");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Another directory…");
    await terminal.click(`${basename(server.projectDir)} ▾`);
    await terminal.waitForText("Another directory…");
    await terminal.click(other);
    await terminal.waitForText("other-place ▾");
    const switched = Date.now();
    await terminal.waitForText("feature/");
    assert.ok(Date.now() - switched < 2_500, "read at once, not with the next regular look");
    assert.match((await terminal.screen())[0]!, /^other-place ▾ +feature\/.*top +\/.*other-place$/);
    assert.equal(terminal.written().includes("\x1b[31mtop"), false, "a branch name cannot control the terminal");
  });

  it("adds a project from the list of projects, asks again for a wrong path, and Esc goes back", async () => {
    const added = join(server.runtime.root, "added-place");
    await mkdir(added);
    tui = joinTui(server, { rows: 30, columns: 120 });
    const { terminal } = tui;
    const here = `${basename(server.projectDir)} ▾`;
    const add = async (): Promise<void> => {
      await terminal.waitForText("▸ other-place");
      terminal.press(KEYS.f3);
      await terminal.waitForText("Add project…");
      await terminal.click("Add project…");
      await terminal.waitForText(/Add a project[\s\S]*Absolute path/);
    };
    await add();
    terminal.press(KEYS.escape);
    await terminal.waitForText(here);
    await terminal.waitForText(CONNECTED);
    await add();
    terminal.type(join(added, "nowhere"));
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Add a project[\s\S]*This directory does not exist\.[\s\S]*Absolute path/);
    terminal.type(added);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/^added-place ▾[\s\S]*Connected/);
    terminal.press(KEYS.f3);
    await terminal.waitForText("Add project…");
    await terminal.click(server.projectDir);
    await terminal.waitForText(here);
    await terminal.waitForText("▾ added-place");
  });

  it("says that a chat elsewhere waits, and goes there from the menu", async () => {
    await server.startChat("here");
    const { tab, chatId, projectId } = await chatElsewhere();
    try {
      tui = joinTui(server, { rows: 30 });
      const { terminal } = tui;
      await terminal.waitForText("▾ other-place");
      terminal.press(KEYS.focusOut);
      tab.send({ command: "chat/send", projectId, chatId, text: "please permission" });
      await terminal.waitForText("1 waiting in other projects");
      assert.match(terminal.written(), /Schaltpult: The agent needs your answer in another project\x07/);
      terminal.press(KEYS.focusIn);
      terminal.press(KEYS.f5);
      await terminal.click("Project");
      await terminal.waitForText("Go to next chat needing input");
      await terminal.click("Go to next chat needing input");
      await terminal.waitForText("Smoke | other-place");
      await terminal.waitForText("Smoke permission");
      await terminal.waitForNoText("waiting in other projects");
    } finally {
      tab.ws.terminate();
    }
  });

  it("F7 goes from a chat that waits to the one of the other project, and back", async () => {
    const { chatId: hereId } = await launchViaConsent(server.browser, server.projectId, "smoke");
    const { tab, chatId, projectId } = await chatElsewhere();
    try {
      tui = joinTui(server, { rows: 30 });
      const { terminal } = tui;
      await terminal.waitForText("▾ other-place");
      terminal.press(KEYS.f7);
      await terminal.waitForText("No chat needs your answer.");
      tab.send({ command: "chat/send", projectId, chatId, text: "please permission" });
      await terminal.waitForText("1 waiting in other projects");
      terminal.press(KEYS.f7);
      await terminal.waitForText("Smoke | other-place");
      await terminal.waitForText("Smoke permission");
      server.browser.send({ command: "chat/send", projectId: server.projectId, chatId: hereId, text: "please permission" });
      await terminal.waitForText("1 waiting in other projects");
      terminal.press(KEYS.f7);
      await terminal.waitForText(/Smoke \| project-/);
      await terminal.waitForText("Smoke permission");
      await terminal.waitForText(CONNECTED);
      terminal.press(KEYS.f7);
      await terminal.waitForText("Smoke | other-place");
    } finally {
      tab.ws.terminate();
    }
  });

  it("does not start the agent chosen for a project that was left before it was there", async () => {
    const third = join(server.runtime.root, "third-place");
    await mkdir(third);
    const thirdId = await selectProjectId(server.origin, server.cookie, third);
    tui = joinTui(server, { rows: 40, columns: 120 });
    const { terminal } = tui;
    await terminal.waitForText("▸ other-place");
    await terminal.click("▾ project-");
    await terminal.waitForText("▸ project-");
    await terminal.click("▸ other-place");
    await terminal.waitForText("▸ Echo");
    await terminal.click("▸ Echo");
    await terminal.waitForText("New chat");
    // New connections wait at the server's door.
    const http = server.runtime.server;
    const doors = http.listeners("upgrade") as ((...args: unknown[]) => void)[];
    const waiting: unknown[][] = [];
    http.removeAllListeners("upgrade");
    http.on("upgrade", (...args: unknown[]) => { waiting.push(args); });
    try {
      await terminal.click("New chat");
      await terminal.waitForText(/^other-place ▾/);
      terminal.press(KEYS.f3);
      await terminal.waitForText("Another directory…");
      await terminal.click("Another directory…");
      await terminal.waitForText("Choose a project");
    } finally {
      http.removeAllListeners("upgrade");
      for (const door of doors) http.on("upgrade", door);
    }
    for (const args of waiting) for (const door of doors) door.apply(http, args);
    await terminal.click("third-place");
    await terminal.waitForText(/^third-place ▾[\s\S]*This project has no chats/);
    await terminal.waitForText(CONNECTED);
    // Negative window: an offer to launch would appear with the connected view.
    await delay(300);
    assert.doesNotMatch(await terminal.text(), /Allow and start/);
    assert.equal(server.runtime.server.projects.get(thirdId)!.application(), undefined);
  });

  it("keeps the whole of a text that is too long for the server, also in the editor", async () => {
    await server.startChat("only chat");
    const long = `${"long words ".repeat(10_000)}the very end`;
    const seen: string[] = [];
    tui = joinTui(server, { rows: 30, editFile: async path => { seen.push(await readFile(path, "utf8")); await writeFile(path, long); } });
    const { terminal } = tui;
    await terminal.waitForText(CONNECTED);
    await terminal.click("Chat 1");
    await terminal.waitForText(READY);
    terminal.press("\x1be");
    await terminal.waitForText("the very end");
    terminal.press("\x1be");
    await waitForAsync(() => seen.length >= 2, "two editor reads", { timeoutMs: 5_000, intervalMs: 20 });
    assert.deepEqual(seen, ["", long]);
    await terminal.waitForText("the very end");
    await go(terminal, other);
    await go(terminal, server.projectDir);
    await terminal.waitForText("1 unsent text of ended chats is kept");
  });

  it("forgets another saved project after asking, and refuses the open one as in use", async () => {
    tui = joinTui(server, { rows: 40, columns: 120 });
    const { terminal } = tui;
    await terminal.waitForText(CONNECTED);
    await terminal.waitForText("▸ other-place");
    const listed = async (): Promise<Array<{ id: string; canonicalDir: string }>> => {
      const response = await fetch(`${server.origin}/api/projects`, { headers: { cookie: server.cookie } });
      assert.equal(response.status, 200);
      return ((await response.json()) as { projects: Array<{ id: string; canonicalDir: string }> }).projects;
    };
    const otherId = (await listed()).find(project => project.canonicalDir === other)!.id;
    terminal.press(KEYS.f3);
    await terminal.waitForText("Forget project…");
    await terminal.click("Forget project…");
    await terminal.waitForText(/Forget project(?!…)/);
    await terminal.waitForText(/Project in use — stop its work first/);
    await terminal.waitForText("other-place");

    await terminal.click("other-place");
    await terminal.waitForText("Forget other-place?");
    for (const shown of ["agent definitions", "settings", "consents", "favourites", "permission rules", "fresh entry", "history, sessions and", "saved messages", "agents' own sessions stay as they are", "project folder"]) {
      await terminal.waitForText(shown);
    }
    // Leaving the question sends nothing; the project stays.
    terminal.press(KEYS.escape);
    await terminal.waitForText(/Forget project(?!…)/);
    assert.ok((await listed()).some(project => project.id === otherId), "a cancelled forget keeps the project");

    await terminal.click("other-place");
    await terminal.waitForText("Forget other-place?");
    await pastGuard();
    await terminal.click("Forget project");
    await terminal.waitForText(/other-place was forgotten\./);
    assert.equal((await listed()).some(project => project.id === otherId), false, "the project is gone from the catalog");
    assert.equal((await stat(other)).isDirectory(), true, "the folder itself stays");
  });

  it("shows the project-in-use refusal in the question for a project another chat uses", async () => {
    const { tab } = await chatElsewhere();
    try {
      tui = joinTui(server, { rows: 40, columns: 120 });
      const { terminal } = tui;
      await terminal.waitForText(CONNECTED);
      await terminal.waitForText("▸ other-place");
      terminal.press(KEYS.f3);
      await terminal.waitForText("Forget project…");
      await terminal.click("Forget project…");
      await terminal.waitForText(/Forget project(?!…)/);
      await terminal.click("other-place");
      await terminal.waitForText("Forget other-place?");
      await pastGuard();
      await terminal.click("Forget project");
      await terminal.waitForText("Project in use — stop its work first");
      const response = await fetch(`${server.origin}/api/projects`, { headers: { cookie: server.cookie } });
      const projects = ((await response.json()) as { projects: Array<{ canonicalDir: string }> }).projects;
      assert.ok(projects.some(project => project.canonicalDir === other), "the project stays listed");
    } finally {
      tab.ws.terminate();
    }
  });

  it("works in a narrow terminal", async () => {
    const { tab } = await chatElsewhere();
    try {
      tui = joinTui(server, { rows: 24, columns: 50 });
      const { terminal } = tui;
      await terminal.waitForText("▾ other-place");
      await terminal.click("Chat 1");
      await terminal.waitForText(READY);
    } finally {
      tab.ws.terminate();
    }
  });
});
