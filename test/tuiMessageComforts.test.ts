// Comforts around the message of the terminal client: saved prompts, quotes,
// comments on changes, a chat marked as unread, and what came while away.

import assert from "node:assert/strict";
import { filterMenu, joinTui, openTui, pastGuard, startChatFromMenu, startTuiServer, type RunningTui, type TuiServer, READY, disposeTui, replaceTuiServer } from "./support/tuiHarness.js";
import { KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";
import { paragraphs } from "../src/tui/copyPage.js";
import { delay } from "./support/ticks.js";

const DOWN = "\x1b[B";
const SHIFT_DOWN = "\x1b[1;2B";
describe("terminal client: message comforts", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;

  afterEach(async () => {
    await disposeTui(server, tui);
    tui = undefined;
  });

  async function open(): Promise<VirtualTerminal> {
    server = await startTuiServer();
    tui = await openTui(server, { rows: 30 });
    return tui.terminal;
  }

  async function chat(terminal: VirtualTerminal, prompt: string): Promise<string> {
    const chatId = await server.startChat(prompt);
    await terminal.waitForText("Conversation 1");
    await terminal.click("Conversation 1  ");
    await terminal.waitForText(READY);
    return chatId;
  }

  const menu = filterMenu;

  it("saves the message as a prompt, puts it back later and removes it", async () => {
    const terminal = await open();
    await chat(terminal, "hello");
    await menu(terminal, "Saved prompts");
    await terminal.waitForText("No prompt is saved yet");
    terminal.press(KEYS.escape);
    terminal.press(KEYS.escape);
    terminal.type("write the tests");
    await menu(terminal, "Saved prompts");
    await terminal.waitForText("Save the message as a prompt");
    await terminal.click("Save the message as a prompt");
    await terminal.waitForText("Name");
    terminal.type("Tests");
    await pastGuard();
    await terminal.click("  Save ");
    await terminal.waitForText("The prompt is saved.");
    terminal.press(KEYS.ctrlC);
    await terminal.waitForText("The message is cleared");
    await menu(terminal, "Saved prompts");
    await terminal.waitForText(/Tests\s[\s\S]*write the tests/);
    await terminal.click("write the tests");
    await terminal.waitForNoText("Esc: back");
    await terminal.waitForText("write the tests");
    await menu(terminal, "Saved prompts");
    await terminal.waitForText("Remove a saved prompt");
    await terminal.click("Remove a saved prompt");
    await terminal.waitForText(/Remove a saved prompt(?!…)/);
    await terminal.click("Tests  ");
    await terminal.waitForText("No prompt is saved.");
  });

  it("quotes an answer in the message", async () => {
    const terminal = await open();
    await chat(terminal, "a quotable thing");
    await menu(terminal, "Quote in message");
    await terminal.waitForText("Answer:");
    await terminal.click("Answer: a quotable");
    await terminal.waitForText(/> .*a quotable thing/);
  });

  it("comments on lines of the changes and puts the comments into the message", async () => {
    const terminal = await open();
    await startChatFromMenu(terminal, "Scripted", { consent: "click" });
    terminal.type("diffs");
    terminal.press(KEYS.enter);
    await terminal.waitForText("3 changed files");
    await menu(terminal, "Review changes");
    await terminal.waitForText("Changes in this chat");
    terminal.press(KEYS.enter);
    await terminal.waitForText("1/3 ");
    terminal.press(DOWN);
    terminal.press(SHIFT_DOWN);
    terminal.press(KEYS.enter);
    await terminal.waitForText("Comment on @");
    terminal.type("rename this");
    await pastGuard();
    await terminal.click("Add comment");
    await terminal.waitForText("Your comments");
    await terminal.waitForText("rename this");
    terminal.press(KEYS.escape);
    await terminal.waitForText("Put 1 comment into the message");
    await terminal.click("Put 1 comment into the message");
    await terminal.waitForText(/```diff[\s\S]*rename this/);
    await menu(terminal, "Review changes");
    await terminal.waitForText("Changes in this chat");
    assert.doesNotMatch(await terminal.text(), /Put 1 comment/);
  });

  it("keeps a chat unread that the user marked, until it is opened again", async () => {
    const terminal = await open();
    await chat(terminal, "hello");
    terminal.type("x");
    await terminal.waitForText(/> +Conversation 1/);
    await menu(terminal, "Mark this chat as unread");
    await terminal.waitForText(/\* Conversation 1/);
    terminal.type("y");
    // Negative window: typing would mark the chat read within this window if it opened it.
    await delay(300);
    assert.match(await terminal.text(), /\* Conversation 1/, "typing is no opening");
    await terminal.click("Conversation 1  ");
    await terminal.waitForNoText("* Conversation 1");
  });

  it("says what came while the terminal was in the background", async () => {
    const terminal = await open();
    const chatId = await chat(terminal, "hello");
    terminal.press(KEYS.focusOut);
    server.send(chatId, "while you were away");
    await terminal.waitForText("New since you left: 1 answer");
  });
});

describe("terminal client: what can be quoted", () => {
  it("splits an answer into paragraphs and keeps a code block whole", () => {
    assert.deepEqual(paragraphs("one\ntwo\n\n```ts\na\n\nb\n```\n\nend"), ["one\ntwo", "```ts\na\n\nb\n```", "end"]);
    assert.deepEqual(paragraphs("\n\n"), []);
  });
});
