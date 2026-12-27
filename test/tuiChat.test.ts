// Using the terminal client: start a chat, write, answer, stop, close. A real
// server, real agents, and a terminal emulator that shows what a user sees.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { joinTui, startTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

/** The panel ignores answers this long after a new question. */
const pastGuard = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 450));

describe("terminal client: chats", function () {
  this.timeout(30_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await tui?.quit();
    tui = undefined;
    await server.dispose();
  });

  async function open(options: Parameters<typeof joinTui>[1] = {}, agentEnv: Record<string, string> = {}): Promise<VirtualTerminal> {
    server = await startTuiServer(undefined, agentEnv);
    tui = joinTui(server, options);
    await tui.terminal.waitForText("Connected");
    return tui.terminal;
  }

  /** Start a chat with the agent of that name through the picker and consent. */
  async function start(terminal: VirtualTerminal, agent: "Echo" | "Scripted" | "Smoke"): Promise<void> {
    terminal.press(KEYS.f4);
    await terminal.waitForText(/Start a new chat with[\s\S]*Smoke/);
    for (let i = ["Echo", "Scripted", "Smoke"].indexOf(agent); i > 0; i--) terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Allow and start");
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Ready \|/);
  }

  function say(terminal: VirtualTerminal, text: string): void {
    terminal.type(text);
    terminal.press(KEYS.enter);
  }

  it("shows the exact command before a start, and Esc starts nothing", async () => {
    const terminal = await open();
    terminal.press(KEYS.f4);
    await terminal.waitForText(/Start a new chat with[\s\S]*Scripted/);
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    const screen = await terminal.waitForText("Allow and start");
    assert.match(screen, /2\. --flag=two words/);
    assert.match(screen, /ACP_V2_AGENT_CHILD/);
    // An Enter that was meant for the list must not start the agent.
    terminal.press(KEYS.enter);
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Allow and start");
    assert.match(await terminal.waitForText("This project has no chats"), /No chats in this project/);
  });

  it("sends a message, writes several lines and brings earlier messages back", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "first question");
    await terminal.waitForText("Answer to: first question");
    terminal.type("line one");
    terminal.press(KEYS.altEnter);
    terminal.type("line two");
    await terminal.waitForText(/line one\s*\n.*line two/);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Answer to: line one/);
    terminal.press(KEYS.up);
    await terminal.waitForText(/─\n.*line one\s*\n.*line two\s*\n.*─/);
  });

  it("queues while the agent works, and the menu removes a queued message", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "slow");
    await terminal.waitForText("The agent works");
    say(terminal, "later please");
    await terminal.waitForText("1 queued");
    terminal.press(KEYS.f5);
    await terminal.click("Write & read");
    await terminal.waitForText("Queued messages");
    await terminal.click("Queued messages");
    await terminal.waitForText("Remove: later please");
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("1 queued");
    await terminal.waitForText("first turn done");
    assert.doesNotMatch(await terminal.text(), /Answer to: later please/);
  });

  it("lists what waits in the sidebar instead of above the message box, with its buttons", async () => {
    const terminal = await open({ columns: 160 });
    await start(terminal, "Scripted");
    say(terminal, "cancel-inserted");
    await terminal.waitForText("Working |");
    for (const [at, text] of ["first later", "second later", "third later"].entries()) {
      say(terminal, text);
      await terminal.waitForText(`${at + 1} queued`);
    }
    terminal.press("\x1bi");
    await terminal.waitForText(/Queued +3 queued/);
    const screen = await terminal.waitForNoText("3 queued  Clear all");
    assert.equal(screen.split("first later").length, 2, screen);
    // By click: the last "Remove" is the third message's.
    await terminal.click("Remove");
    await terminal.waitForNoText("third later");
    // By keyboard: past both lists, then "Clear all", the first message, its "Remove".
    for (const key of [KEYS.tab, KEYS.tab, KEYS.tab, KEYS.down, KEYS.down, "\x1b[C", KEYS.enter]) terminal.press(key);
    await terminal.waitForNoText("first later");
    await terminal.waitForText(/Queued +1 queued/);
    terminal.press("\x1bi");
    await terminal.waitForText("1 queued  Clear all");
  });

  it("has the buttons of the queue above the message box, for the mouse and the keyboard", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "cancel-inserted");
    await terminal.waitForText("Working |");
    for (const [at, text] of ["first later", "second later", "third later"].entries()) {
      say(terminal, text);
      await terminal.waitForText(`${at + 1} queued`);
    }
    await terminal.waitForText(/3 queued +Clear all/);
    await terminal.waitForText(/first later +Send now +Remove/);
    await terminal.click("Remove"); // the last one
    await terminal.waitForNoText("third later");
    // "Clear all", the first message's "Send now", its "Remove".
    for (const key of [KEYS.tab, "\x1b[C", "\x1b[C", KEYS.enter]) terminal.press(key);
    await terminal.waitForNoText("first later");
    assert.match(await terminal.text(), /1 queued/);
    terminal.resize(40, 40);
    await terminal.waitForText("1 queued  Manage");
    assert.doesNotMatch(await terminal.text(), /second later +Send now/);
    await terminal.click("Manage");
    await terminal.waitForText("Remove: second later");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Remove: second later");
    terminal.press(KEYS.escape); // from the queue back to the message box
    terminal.type("typed again");
    await terminal.waitForText("typed again");
  });

  it("shows where a message sent into a running turn is, and sends a queued one now", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "cancel-inserted");
    await terminal.waitForText("Working until stopped");
    const now = (text: string): void => { terminal.type(text); terminal.press(KEYS.altS); };
    now("first");
    await terminal.waitForText("[Sent, waiting for the agent] first");
    await terminal.waitForText(/^Sending…/m);
    now("second");
    const screen = await terminal.waitForText("[Sends next] second");
    assert.match(screen, /^Sending…/m, "the first message still waits");
    assert.match(screen, /\[Sent, waiting for the agent\] first/);
    say(terminal, "third");
    await terminal.waitForText("1 queued");
    terminal.press(KEYS.f5);
    await terminal.click("Write & read");
    await terminal.click("Queued messages");
    await terminal.click("Send now: third");
    await terminal.waitForText("[Sends next] third");
    assert.doesNotMatch(await terminal.text(), /1 queued/);
  });

  it("stops the turn on the second Esc only", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "cancel-inserted");
    await terminal.waitForText("Working |");
    terminal.press(KEYS.escape);
    assert.match(await terminal.waitForText("Press Esc again to stop the agent."), /Working \|/);
    terminal.press(KEYS.escape);
    await terminal.waitForText("Ready |");
  });

  it("asks for permission without taking the keyboard, and records the answer", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "permission");
    const asked = await terminal.waitForText("The agent asks for permission");
    assert.match(asked, /\{"query":"permission"\}/);
    terminal.type("still typing");
    await terminal.waitForText("still typing");
    terminal.press(KEYS.tab);
    await terminal.waitForText("Esc: back");
    await pastGuard();
    terminal.press(KEYS.enter);
    const done = await terminal.waitForText("Permission granted");
    assert.match(done, /Allowed · Smoke permission/);
    assert.match(done, /still typing/);
  });

  it("shows an always-allow rule in full before it saves, applies it, and removes it in the menu", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    const request = `rule-request ${JSON.stringify({ type: "command", command: "npm test", cwd: "/", toolCallId: "t" })}`;
    say(terminal, request);
    await terminal.waitForText("Always allow…");
    await pastGuard();
    await terminal.waitForText("Always allow…");
    await terminal.click("Always allow…");
    await terminal.waitForText("Always allow this?");
    const shown = await terminal.waitForText("Save rule and allow");
    assert.match(shown, /Command: npm test/);
    assert.match(shown, /Runs in: \/\s/);
    // The first choice is not the one that saves, and a quick Enter answers nothing.
    assert.match(shown, /> Back/);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Always allow this?");
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForText("Always allow…");
    await pastGuard();
    await terminal.click("Always allow…");
    await terminal.waitForText("Save rule and allow");
    await pastGuard();
    await terminal.click("Save rule and allow");
    await terminal.waitForText("Rule answer: selected");
    terminal.press(KEYS.escape);
    say(terminal, request);
    await terminal.waitForText(/Allowed by your rule: This exact command, command: npm/);
    terminal.press(KEYS.f5);
    await terminal.waitForText("Letters: filter");
    terminal.type("Always allowed");
    await terminal.waitForText("Filter: Always allowed");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Remove: This exact command");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Keep it");
    await pastGuard();
    await terminal.click("  Remove ");
    await terminal.waitForText("The rule is removed.");
    say(terminal, request);
    await terminal.waitForText("The agent asks for permission");
  });

  it("opens and closes the details of tools", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "diffs");
    assert.match(await terminal.waitForText("+1 -1"), /\+ ✓ done, 3 changed files/);
    terminal.press(KEYS.f6);
    const details = await terminal.waitForText('"debug": true');
    assert.match(details, /2 - +"debug": false/);
    terminal.press(KEYS.f6);
    await terminal.waitForNoText('"debug": true');
  });

  it("finds a text in folded tools, goes from match to match and closes without stopping anything", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "diffs");
    await terminal.waitForText("+1 -1");
    say(terminal, "echo-chunks");
    await terminal.waitForText("Ready |");
    terminal.press("\x1bk"); // Alt+K
    await terminal.waitForText("Find in transcript");
    terminal.type("\"debug\"");
    const found = await terminal.waitForText('"debug": true');
    assert.match(found, /1\/2/);
    terminal.press(KEYS.enter);
    await terminal.waitForText("2/2");
    terminal.press(KEYS.enter);
    await terminal.waitForText("1/2");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("1/2");
    // The place where the search ended stays open.
    const after = await terminal.waitForText('"debug": true');
    assert.doesNotMatch(after, /again to stop/);
    terminal.press(KEYS.f5);
    await terminal.waitForText("Letters: filter");
    terminal.type("Find in this chat");
    await terminal.waitForText("Filter: Find in this chat");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Find in transcript");
  });

  it("fills a form, refuses a wrong value and sends the answer after a review", async () => {
    const terminal = await open({ rows: 50 });
    await start(terminal, "Smoke");
    say(terminal, "elicitation:");
    await terminal.waitForText("Smoke elicitation form");
    terminal.press(KEYS.tab);
    await terminal.waitForText("Esc: back");
    await pastGuard();
    terminal.type("!"); // note: "smoke" + "!"
    terminal.press(KEYS.enter); // to Urgent
    terminal.press(KEYS.space);
    await terminal.waitForText("[x] Urgent");
    terminal.press(KEYS.down); // to Count
    terminal.type("9"); // 29, above the maximum
    for (let i = 0; i < 3; i++) terminal.press(KEYS.down);
    terminal.press(KEYS.enter); // Review
    await terminal.waitForText("Enter a valid value.");
    for (let i = 0; i < 3; i++) terminal.press(KEYS.up);
    terminal.press("\x7f");
    for (let i = 0; i < 3; i++) terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    const review = await terminal.waitForText("You are sending:");
    assert.match(review, /Note.*smoke!/);
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForText("Elicitation: answered");
  });

  it("shows the whole address before it opens a link", async () => {
    const opened: string[] = [];
    const terminal = await open({ openBrowser: url => { opened.push(url); } });
    await start(terminal, "Smoke");
    say(terminal, "elicitation:url");
    await terminal.waitForText("https://example.com/smoke-elicitation");
    assert.ok(terminal.written().includes("\x1b]8;;https://example.com/smoke-elicitation\x1b\\"), "the terminal can open it too");
    assert.deepEqual(opened, []);
    terminal.press(KEYS.tab);
    await terminal.waitForText("Esc: back");
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForText("Elicitation: complete");
    assert.deepEqual(opened, ["https://example.com/smoke-elicitation"]);
  });

  it("makes the links of an answer links of the terminal, with the address in view", async () => {
    const terminal = await open();
    await server.startChat("see [the docs](https://example.com/docs) and [this](javascript:alert)");
    await terminal.waitForText(/\n[ *]+Conversation 1/);
    await terminal.click("Conversation 1  ");
    await terminal.waitForText(/the docs \(https:\/\/example\.com\/docs\)/);
    assert.ok(terminal.written().includes("\x1b]8;;https://example.com/docs\x1b\\"));
    assert.doesNotMatch(terminal.written(), /\x1b\]8;;javascript/);
  });

  it("completes agent commands and project files", async () => {
    const terminal = await open();
    await mkdir(join(server.projectDir, "source"));
    await writeFile(join(server.projectDir, "source", "needle.txt"), "x");
    await start(terminal, "Scripted");
    // The agent names its commands and options once a message opened its session.
    say(terminal, "hello");
    await terminal.waitForText("Answer to: hello");
    terminal.type("/te");
    await terminal.waitForText("Run the tests");
    terminal.press(KEYS.enter); // no arguments: complete and send
    await terminal.waitForText("Answer to: /test");
    terminal.type("read @sou");
    await terminal.waitForText("source/");
    terminal.press(KEYS.tab);
    await terminal.waitForText("needle.txt");
    terminal.press(KEYS.tab);
    await terminal.waitForText("read @source/needle.txt");
  });

  it("keeps an unsent text per chat, and Ctrl+C empties the box before it quits", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    terminal.type("half a thought");
    await terminal.waitForText("half a thought");
    await start(terminal, "Echo");
    await terminal.waitForNoText("half a thought");
    terminal.press(KEYS.tab); // to the list
    terminal.press(KEYS.up);
    terminal.press(KEYS.enter);
    await terminal.waitForText("half a thought");
    terminal.press(KEYS.ctrlC);
    await terminal.waitForNoText("half a thought");
    assert.equal(tui!.ended(), undefined);
    terminal.press(KEYS.up);
    await terminal.waitForText("half a thought");
  });

  it("changes a session option and stops and closes the chat from the menu", async () => {
    const terminal = await open({}, { SMOKE_OPTIONS: "1" });
    await start(terminal, "Smoke");
    // The agent names its options once a message opened its session.
    say(terminal, "hello");
    await terminal.waitForText("Smoke stream 2.");
    terminal.press(KEYS.f5);
    terminal.type("model");
    await terminal.waitForText(/Model….*Model One/);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Esc: back");
    await pastGuard();
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("Esc: back");
    terminal.press(KEYS.f5);
    terminal.type("model");
    await terminal.waitForText(/Model….*Model Two/);
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Letters: filter");
    terminal.press(KEYS.f5);
    await terminal.click("This chat");
    await terminal.waitForText("Stop and close this chat");
    await terminal.click("Stop and close this chat");
    await terminal.waitForText("No chats in this project");
  });

  it("chooses a model with /model, and sends no message", async () => {
    const terminal = await open({}, { SMOKE_OPTIONS: "1" });
    const windowOf = (screen: string): string => screen.slice(screen.indexOf("┌"), screen.lastIndexOf("└"));
    await start(terminal, "Smoke");
    say(terminal, "hello");
    await terminal.waitForText("Smoke stream 2.");
    // From the completion: Enter takes the command and carries it out.
    terminal.type("/mod");
    await terminal.waitForText(/\/model +Choose the model/);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Letters: filter[\s\S]*Model One[\s\S]*Model Two/);
    terminal.type("two");
    await terminal.waitForText("Filter: two");
    assert.doesNotMatch(windowOf(await terminal.text()), /Model One/);
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("Letters: filter");
    terminal.press(KEYS.f5);
    terminal.type("model");
    await terminal.waitForText(/Model….*Model Two/);
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Letters: filter");
    // With a word the list is filtered from the start.
    say(terminal, "/model one");
    await terminal.waitForText("Filter: one");
    assert.doesNotMatch(windowOf(await terminal.text()), /Model Two/);
    terminal.press(KEYS.escape);
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Letters: filter");
    assert.doesNotMatch(await terminal.text(), /\/model/);
    assert.equal((await terminal.text()).match(/Smoke stream 2\./g)?.length, 1, "the agent got only the first message");
  });

  it("shows the options below the message box and changes them there and with Alt+O", async () => {
    const terminal = await open({}, { SMOKE_OPTIONS: "1" });
    await start(terminal, "Smoke");
    say(terminal, "hello");
    await terminal.waitForText(/─{20}\s*\n[^\n]*Model: Model One ▴/);
    await terminal.click("Model One ▴");
    await terminal.waitForText(/Letters: filter[\s\S]*Model Three/);
    terminal.type("two");
    await terminal.waitForText("Filter: two");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Model: Model Two ▴");
    await terminal.waitForNoText("Letters: filter");
    // One page: the values unfold below their option, and a choice folds them.
    terminal.press("\x1bo");
    await terminal.waitForText(/Session options[\s\S]*Model +Model Two ▾/);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Model +Model Two ▴[\s\S]*○ Model One[\s\S]*● Model Two[\s\S]*○ Model Three/);
    terminal.press(KEYS.down);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Session options[\s\S]*Model +Model One ▾/);
    await terminal.waitForNoText("○");
    // The filter finds folded values.
    terminal.type("three");
    await terminal.waitForText(/Filter: three[\s\S]*○ Model Three/);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Session options[\s\S]*Model +Model Three ▾/);
    await terminal.waitForNoText("Filter: three");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Session options");
    say(terminal, "/options");
    await terminal.waitForText("Session options");
  });

  it("offers /options before the agent names any, and says how options arrive", async () => {
    const terminal = await open();
    await start(terminal, "Smoke");
    terminal.type("/opt");
    await terminal.waitForText(/\/options +Model and other options/);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Session options");
    await terminal.waitForText("The agent has not named any options. Some agents do so after the first message.");
    terminal.press(KEYS.escape);
    await terminal.waitForNoText("Session options");
  });

  it("switches an on/off option without a list of values", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "hello");
    await terminal.waitForText("Verbose: Off");
    terminal.press("\x1bo");
    await terminal.waitForText(/Verbose +Off(?! ▾)/);
    terminal.type("verb");
    await terminal.waitForText("Filter: verb");
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Verbose +On/);
    await terminal.waitForNoText("(changing)");
    assert.doesNotMatch(await terminal.text(), /[○●] O(n|ff)/);
    terminal.press(KEYS.enter);
    await terminal.waitForText(/Verbose +Off/);
    terminal.press(KEYS.escape);
    await terminal.waitForText("Verbose: Off");
  });

  it("offers a message back that was refused for a sign-in", async () => {
    const terminal = await open({}, { V2_AGENT_AUTH: "1" });
    await start(terminal, "Scripted");
    say(terminal, "do not lose me");
    await terminal.waitForText("The agent did not run this message.");
    terminal.type("newer text");
    await terminal.waitForText("newer text");
    terminal.press(KEYS.tab);
    await terminal.waitForText("Esc: back");
    await pastGuard();
    terminal.press(KEYS.enter);
    // A box with a text of its own is never overwritten without asking.
    await terminal.waitForText("The message box has a text of its own");
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("Not delivered");
    await terminal.waitForText(/newer text[\s\S]*do not lose me/);
  });

  it("offers to reconnect an agent that crashed", async () => {
    const terminal = await open({}, { SMOKE_CRASH_ON_PROMPT: "1" });
    await start(terminal, "Smoke");
    say(terminal, "die");
    await terminal.waitForText("The agent stopped unexpectedly");
    terminal.press(KEYS.tab);
    await terminal.waitForText("Esc: back");
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForText("Start a new session");
  });

  it("asks before it stops a working chat, and keeps it by default", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    say(terminal, "cancel-inserted");
    await terminal.waitForText("Working |");
    terminal.press(KEYS.f5);
    await terminal.click("This chat");
    await terminal.waitForText("Stop and close this chat");
    await terminal.click("Stop and close this chat");
    await terminal.waitForText("a turn is still running");
    terminal.press(KEYS.tab);
    await terminal.waitForText("Esc: back");
    await pastGuard();
    terminal.press(KEYS.enter);
    await terminal.waitForNoText("Stop this conversation?");
    assert.match(await terminal.text(), /Working \|/);
  });

  it("shows an agent's usage report without letting the terminal act on it", async () => {
    const terminal = await open({}, { SMOKE_OPTIONS: "1", SMOKE_CURRENCY: "\x1b]52;c;aGFja2Vk\x07EVIL" });
    await start(terminal, "Smoke");
    say(terminal, "hello");
    await terminal.waitForText(/0\.25.*EVIL|EVIL.*0\.25/);
    assert.doesNotMatch(terminal.written(), /\x1b\]52;c;aGFja2Vk/);
  });

  it("shows pasted control sequences without letting the terminal act on them", async () => {
    const terminal = await open();
    await start(terminal, "Scripted");
    terminal.press("\x1b[200~pasted \x1b]0;evil\x07 text\x1b[201~");
    await terminal.waitForText("pasted");
    assert.doesNotMatch(terminal.written(), /\x1b\]0;evil/);
  });
});
