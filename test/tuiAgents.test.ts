// Agent definitions in the terminal client: add, edit, conflict and removal,
// against a real server that another client uses too.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentDefinitionsPage, agentForm, createAgentDefinitions } from "../src/tui/agentDefinitions.js";
import type { ServerFrame } from "../src/wire/standaloneFrames.js";
import type { AgentProtocol } from "../src/domain/agentProtocol.js";
import { createTheme } from "../src/tui/theme.js";
import { filterMenu, openTui, pastGuard, startTuiServer, type RunningTui, type TuiServer, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

type Stored = Record<string, { command: string; args?: string[]; env?: Record<string, string>; displayName?: string; protocol?: AgentProtocol; hiddenOptions?: string[] }>;

describe("terminal client: agent definitions", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function open(more: Stored = {}): Promise<VirtualTerminal> {
    server = await startTuiServer(undefined, {}, more);
    tui = await openTui(server, { columns: 140, rows: 60 });
    return tui.terminal;
  }
  const globals = async (): Promise<Stored> => JSON.parse(await readFile(join(server.runtime.root, "agents.json"), "utf8")) as Stored;

  async function agents(terminal: VirtualTerminal): Promise<void> {
    await filterMenu(terminal, "Agent definitions");
    await terminal.waitForText("Add agent…");
  }
  async function agent(terminal: VirtualTerminal, label: string, entry: string): Promise<void> {
    await agents(terminal);
    await terminal.waitForText(new RegExp(`${label} +Global`));
    await terminal.click(`${label}  `);
    await terminal.click(entry);
    await pastGuard();
  }
  /** Save as the other client, for all projects. */
  async function saveElsewhere(name: string, command: string): Promise<void> {
    const { browser, projectId } = server;
    browser.send({ command: "configuration/read", projectId });
    const read = await browser.waitFor(
      (frame): frame is Extract<ServerFrame, { t: "configuration/management" }> => frame.t === "configuration/management",
      "definitions",
    );
    const expectedRevision = read.entries.find(entry => entry.name === name)?.layers.global?.revision ?? null;
    browser.send({ command: "configuration/agent-definition-save", projectId, scope: "global", name, agentDefinition: { command }, expectedRevision });
    await browser.waitFor(frame => frame.t === "configuration/saved", "saved elsewhere");
  }

  it("adds an agent for all projects from the list of a new chat", async () => {
    const terminal = await open();
    await terminal.click("F4 new");
    await terminal.click("Add agent…");
    await terminal.waitForText("Display name");
    await pastGuard();
    await terminal.click("Save agent");
    await terminal.waitForText("Name is required");
    await terminal.click("( ) Global");
    await terminal.click("Add an argument");
    terminal.type("--two words");
    await terminal.click("Add an environment value");
    terminal.type("TOKEN");
    terminal.press(KEYS.enter);
    terminal.type("a=b c");
    await terminal.click("( ) Auto");
    const rows = (await terminal.screen()).map((line, index) => ({ line, index })).filter(({ line }) => /\[ .*\]/.test(line));
    const at = async (row: number, text: string): Promise<void> => {
      const { line, index } = rows[row]!;
      for (const end of ["M", "m"]) terminal.press(`\x1b[<0;${line.indexOf("[") + 3};${index + 1}${end}`);
      terminal.type(text);
      await terminal.waitForText(text);
    };
    await at(0, "mine");
    await at(2, "/bin/my agent");
    await terminal.waitForText("Will save a Global agent definition: /bin/my agent, Auto, 1 argument(s), 1 environment value(s)");
    await terminal.click("Save agent");
    await terminal.waitForText("Saved mine for all projects.");
    assert.deepEqual((await globals()).mine, { command: "/bin/my agent", args: ["--two words"], env: { TOKEN: "a=b c" }, protocol: "auto" });
    assert.ok((await globals()).echo !== undefined);
  });

  it("changes one field and keeps the others, also what was typed before Esc", async () => {
    const terminal = await open({ kept: { command: "old", args: ["", "x"], env: { SECRET: "s3cret" }, displayName: "Kept one", protocol: "v2", hiddenOptions: ["mode"] } });
    await agent(terminal, "Kept one", "Edit…");
    await terminal.click("[old");
    terminal.press(KEYS.end);
    terminal.type("er");
    await terminal.waitForText("older");
    terminal.press(KEYS.escape);
    await terminal.click("Go on editing…");
    await terminal.waitForText("older");
    await pastGuard();
    await terminal.click("Save agent");
    await terminal.waitForText("Saved kept for all projects.");
    assert.deepEqual((await globals()).kept, { command: "older", args: ["", "x"], env: { SECRET: "s3cret" }, displayName: "Kept one", protocol: "v2", hiddenOptions: ["mode"] });
  });

  it("never overwrites a change of another client without asking", async () => {
    const terminal = await open({ shared: { command: "first" } });
    await agent(terminal, "shared", "Edit…");
    await terminal.click("[first");
    terminal.press(KEYS.end);
    terminal.type("-mine");
    await terminal.waitForText("first-mine");
    await saveElsewhere("shared", "theirs");
    await terminal.waitForText("Configuration changed in another client. Your edits are kept.");
    await terminal.click("Save agent");
    await terminal.waitForText("This entry changed in another client. Nothing was written.");
    await terminal.waitForText("Current in Global: theirs");
    assert.equal((await globals()).shared!.command, "theirs");
    await pastGuard();
    await terminal.click("Apply mine");
    await terminal.waitForText("Saved shared for all projects.");
    assert.equal((await globals()).shared!.command, "first-mine");
  });

  it("removes a project's own definition, and the global one with its chats after a question", async () => {
    const terminal = await open();
    await server.startChat("hello");
    await terminal.waitForText("Conversation 1");
    await agent(terminal, "Echo", "Edit…");
    await terminal.click("( ) This project");
    await terminal.click("Save agent");
    await terminal.waitForText("Saved echo for this project only.");
    terminal.press(KEYS.escape);
    await terminal.click("Remove from this project…");
    await terminal.waitForText("After removal this name reveals the Global agent definition.");
    await pastGuard();
    await terminal.click("Confirm removal");
    await terminal.waitForText("Removed the echo override — Global is effective again.");
    terminal.press(KEYS.escape);
    await terminal.click("Remove for all projects…");
    await terminal.waitForText(/1 live chat\(s\) will be stopped: project-\w+ \(1\)\./);
    assert.ok((await globals()).echo !== undefined, "nothing is removed before the answer");
    await pastGuard();
    await terminal.click("Confirm removal");
    await terminal.waitForText("Removed echo. 1 chat(s) stopped.");
    assert.equal((await globals()).echo, undefined);
    terminal.press(KEYS.escape);
    await terminal.waitForText("This agent definition no longer exists.");
  });
});

describe("terminal client: agent form", () => {
  function setup(definition: Stored[string]) {
    const posted: Record<string, unknown>[] = [];
    const agents = createAgentDefinitions({
      post: message => { posted.push(message); }, live: () => true, projectId: () => "p", nameOf: id => id, tell: () => {}, changed: () => {},
    });
    const receive = (message: ServerFrame): void => { agents.frames.get(message.t)!.handle(message); };
    agents.read();
    const layer = { agentDefinition: definition, revision: "r1" };
    const management: Extract<ServerFrame, { t: "configuration/management" }> = {
      t: "configuration/management", projectId: "p", revision: "r1",
      entries: [{ name: "a", scope: "global", entryRevision: "r1", agentDefinition: definition, layers: { global: layer } }],
    };
    receive(management);
    const host = { close: () => {}, newChat: () => {} };
    const form = agentForm(agents, createTheme({}), host, "a");
    const shown = (): string => form().rows.map(row => row.kind === "text" ? row.text : "label" in row ? row.label : row.value).join("\n");
    const choose = (label: string): void => { const row = form().rows.find(entry => entry.kind === "choice" && entry.label === label); assert.ok(row?.kind === "choice", label); row.run(); };
    return { agents, posted, shown, choose, page: agentDefinitionsPage(agents, createTheme({}), host) };
  }

  it("keeps the typed text when the connection ends before the answer", () => {
    const { agents, posted, shown, choose } = setup({ command: "run" });
    choose("Add an argument");
    choose("Save agent");
    assert.equal(posted.at(-1)!.command, "configuration/agent-definition-save");
    assert.match(shown(), /Saving/);
    agents.disconnected();
    assert.match(shown(), /The connection was lost before the server answered/);
    assert.match(shown(), /Remove argument 1/);
  });

  it("saves a text that one line cannot show as it was, and draws no control characters", () => {
    const { posted, shown, choose, page } = setup({ command: "run", args: ["two\nlines\x1b[31m"], env: { TOKEN: "hush" } });
    assert.ok(!shown().includes("\x1b[31m"));
    assert.ok(!JSON.stringify(page.entries()).includes("hush"), "the list shows no environment values");
    choose("Save agent");
    assert.deepEqual(posted.at(-1)!.agentDefinition, { command: "run", args: ["two\nlines\x1b[31m"], env: { TOKEN: "hush" }, protocol: "v1" });
  });
});
