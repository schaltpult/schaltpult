// "Continue with another agent" in the terminal menu: the page loads the other
// agents, shows the warning and sends the chosen scope.

import assert from "node:assert/strict";
import { createChatFeed } from "../src/client/chatFeed.js";
import { chatMenu } from "../src/tui/chatMenu.js";
import { continueWithPage } from "../src/tui/continueWithPage.js";
import { createTheme } from "../src/tui/theme.js";
import { ComposerView } from "../src/tui/views/composerView.js";
import { createKeymap } from "../src/tui/keymap.js";
import { MAX_DRAFT_TEXT_LENGTH } from "../src/domain/wireLimits.js";
import { messageText } from "../src/messages/catalog.js";
import type { HostMessage } from "../src/wire/protocol.js";
import type { PromptModel, PromptRow } from "../src/tui/views/promptPanel.js";
import type { ContinueOptionsAnswer } from "../src/wire/protocol.js";
import { CONTINUE_WITH_COPY } from "../src/presentation/continueWith.js";
import { CONTINUE_TEXT_LIMIT } from "../src/domain/continueWith.js";
import { snapshotFrame, viewFrame } from "./support/frames.js";
import { menuHostStub, tuiClientStub, tuiStub } from "./support/tuiStubs.js";

type ChoiceRow = Extract<PromptRow, { kind: "choice" }>;

const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

function choice(model: PromptModel, label: string): ChoiceRow {
  const row = model.rows.find((candidate): candidate is ChoiceRow => candidate.kind === "choice" && candidate.label === label);
  assert.ok(row, `choice ${label}`);
  return row;
}

function menuWith(options: {
  ask: () => Promise<ContinueOptionsAnswer | undefined>;
  command?: (command: string, extra?: Record<string, unknown>) => boolean;
}) {
  const feed = createChatFeed();
  feed.apply(viewFrame("c"));
  feed.apply(snapshotFrame("c", [{ type: "user", id: "u1", text: "hello" }]));
  const commands: Array<{ command: string; extra?: Record<string, unknown> }> = [];
  const client = tuiClientStub({
    feed,
    continueOptions: options.ask,
    command: (command, ...fields) => {
      const extra = fields[0] as Record<string, unknown> | undefined;
      commands.push({ command, ...(extra === undefined ? {} : { extra }) });
      return options.command?.(command, extra) ?? true;
    },
  });
  const told: string[] = [];
  let closed = 0;
  const host = menuHostStub({
    close: () => { closed += 1; },
    tell: text => { told.push(text); },
    view: () => ({ agentsHidden: false, menuLayout: "flat" }),
  });
  const menu = chatMenu(client, createTheme({}), host);
  return {
    menu, commands, told,
    closed: () => closed,
  };
}

describe("Continue with another agent (terminal)", () => {
  it("opens from the chat menu, loads the other agents and sends the chosen scope", async () => {
    let resolve!: (answer: ContinueOptionsAnswer | undefined) => void;
    const m = menuWith({ ask: () => new Promise(done => { resolve = done; }) });
    const entry = m.menu.entries().find(candidate => candidate.id === "continue-with");
    assert.ok(entry, "the chat menu offers Continue with");
    assert.equal(entry.label, CONTINUE_WITH_COPY.action);
    const page = entry.open!();
    assert.equal(page.title, CONTINUE_WITH_COPY.title);
    assert.equal(page.note!(), CONTINUE_WITH_COPY.loading);
    assert.deepEqual(page.entries(), []);

    resolve({ chatId: "c", agents: [{ name: "two", displayName: "Agent Two" }] });
    await tick();
    assert.equal(page.note!(), CONTINUE_WITH_COPY.help);
    const row = page.entries()[0]!;
    assert.equal(row.label, "Agent Two");
    assert.equal(row.detail, "two");

    const model = row.ask!()();
    assert.equal(model.title, "Continue with Agent Two");
    const texts = model.rows.filter((candidate): candidate is Extract<PromptRow, { kind: "text" }> => candidate.kind === "text").map(candidate => candidate.text);
    assert.ok(texts.includes(CONTINUE_WITH_COPY.warning({ agent: "Agent Two" })));
    assert.ok(texts.includes(CONTINUE_WITH_COPY.toolsLeftOut));
    assert.ok(texts.includes(CONTINUE_WITH_COPY.unsent));
    assert.ok(texts.includes(CONTINUE_WITH_COPY.limit({ limit: CONTINUE_TEXT_LIMIT })));

    choice(model, CONTINUE_WITH_COPY.last).run();
    assert.equal(m.closed(), 1);
    assert.deepEqual(m.commands, [{ command: "chat/continue-with", extra: { agent: "two", scope: "last" } }]);
  });

  it("says when no other agent exists and when the connection is gone", async () => {
    const empty = continueWithPage({
      ask: async () => ({ chatId: "c", agents: [] }),
      submit: () => {},
      tell: () => {},
      refresh: () => {},
      close: () => {},
    }, createTheme({}));
    await tick();
    assert.equal(empty.note!(), CONTINUE_WITH_COPY.empty);
    assert.deepEqual(empty.entries(), []);

    const lost = continueWithPage({
      ask: async () => undefined,
      submit: () => {},
      tell: () => {},
      refresh: () => {},
      close: () => {},
    }, createTheme({}));
    await tick();
    assert.equal(lost.note!(), CONTINUE_WITH_COPY.notConnected);
  });
});

function composerSetup() {
  const feed = createChatFeed();
  const sent: Array<{ command: string; extra?: Record<string, unknown> }> = [];
  const told: string[] = [];
  const tui = tuiStub({ rows: 30, columns: 80 });
  const composer = new ComposerView({
    theme: createTheme({}),
    keys: createKeymap(),
    tui,
    feed,
    command: (command, ...fields) => {
      const extra = fields[0] as Record<string, unknown> | undefined;
      sent.push({ command, ...(extra === undefined ? {} : { extra }) });
    },
    ownCommands: () => [],
    listFiles: async () => [],
    focus: () => {},
    tell: text => { told.push(text); },
  });
  const frame = (message: HostMessage): void => {
    feed.apply(message);
    composer.onFrame(message);
  };
  frame(viewFrame("c"));
  return { composer, frame, sent, told };
}

describe("Continue with another agent: terminal message box", () => {
  it("puts the conversation before typed text and keeps the caret in the text", () => {
    const h = composerSetup();
    for (const character of "my note") h.composer.handleInput(character);
    h.composer.handleInput("\x1b[D");
    h.composer.handleInput("\x1b[D");

    const conversation = "# Chat\n\n## You\n\nhello\n";
    const prefix = "# Chat\n\n## You\n\nhello\n\n";
    h.frame({ t: "draft-recovered", chatId: "c", text: conversation, source: "continue" });

    assert.equal(h.composer.text(), `${prefix}my note`);
    const drafts = h.sent.filter(entry => entry.command === "chat/draft").map(entry => entry.extra?.text);
    assert.equal(drafts.at(-1), `${prefix}my note`);

    h.composer.handleInput("X");
    assert.equal(h.composer.text(), `${prefix}my noXte`);
  });

  it("puts only the conversation into an empty box, with the caret at its end", () => {
    const h = composerSetup();
    const conversation = "# Chat\n\n## You\n\nhello\n";
    h.frame({ t: "draft-recovered", chatId: "c", text: conversation, source: "continue" });
    assert.equal(h.composer.text(), conversation);
    const drafts = h.sent.filter(entry => entry.command === "chat/draft").map(entry => entry.extra?.text);
    assert.equal(drafts.at(-1), conversation);
    h.composer.handleInput("X");
    assert.equal(h.composer.text(), `${conversation}X`);
  });

  it("keeps the user's draft, reports it and tells why when the two together exceed the cap", () => {
    const h = composerSetup();
    const local = "y".repeat(MAX_DRAFT_TEXT_LENGTH - 90_000 + 1);
    h.composer.replace(local);
    const draftsBefore = h.sent.filter(entry => entry.command === "chat/draft").length;

    h.frame({ t: "draft-recovered", chatId: "c", text: "x".repeat(90_000), source: "continue" });

    assert.equal(h.composer.text(), local);
    const drafts = h.sent.filter(entry => entry.command === "chat/draft");
    assert.equal(drafts.length, draftsBefore + 1);
    assert.equal(drafts.at(-1)?.extra?.text, local);
    assert.deepEqual(h.told, [messageText("continue.draft-exists", { limit: MAX_DRAFT_TEXT_LENGTH })]);
  });
});
