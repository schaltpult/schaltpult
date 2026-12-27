// The terminal message box: a send answer for a chat that is not displayed
// settles that chat's stored text, and returning shows the stored text only
// while the server has no draft of its own.

import assert from "node:assert/strict";
import type { TUI } from "@earendil-works/pi-tui";
import { createChatFeed } from "../src/client/chatFeed.js";
import { createKeymap } from "../src/tui/keymap.js";
import { createTheme } from "../src/tui/theme.js";
import { ComposerView } from "../src/tui/views/composerView.js";
import type { HostMessage } from "../src/wire/protocol.js";

type Sent = { command: string; extra?: Readonly<Record<string, unknown>> };

function setup() {
  const feed = createChatFeed();
  const sent: Sent[] = [];
  const tui = {
    requestRender: () => {},
    terminal: { rows: 30, columns: 80 },
  } as unknown as TUI;
  const composer = new ComposerView({
    theme: createTheme({}),
    keys: createKeymap(),
    tui,
    feed,
    command: (command, ...[extra]) => { sent.push({ command, ...(extra === undefined ? {} : { extra }) }); },
    ownCommands: () => [], listFiles: async () => [],
    focus: () => {},
    tell: () => {},
  });
  const frame = (message: HostMessage): void => {
    feed.apply(message);
    composer.onFrame(message);
  };
  const show = (chatId: string, draft?: string): void => {
    frame({
      t: "view", view: "show-chat", chatId, cwd: "/",
      ...(draft === undefined ? {} : { draft }),
    } as HostMessage);
  };
  const type = (text: string): void => { for (const character of text) composer.handleInput(character); };
  const send = (): void => { composer.handleInput("\r"); };
  const state = (chatId: string, value: "accepted" | "refused" | "unconfirmed"): void => {
    frame({ t: "submission-state", chatId, state: value });
  };
  return { composer, feed, sent, frame, show, type, send, state };
}

describe("terminal composer: settling a send of a chat left behind", () => {
  it("removes the stored text when it was accepted while away and does not bring it back", () => {
    const h = setup();
    h.show("a");
    h.type("sent");
    h.send();
    h.show("b");
    h.state("a", "accepted");
    assert.deepEqual(h.composer.unsentTexts(), []);
    h.sent.length = 0;
    h.show("a");
    assert.equal(h.composer.text(), "");
    assert.equal(h.sent.some(entry => entry.command === "chat/draft" && entry.extra?.text === "sent"), false);
  });

  it("keeps a refused text, shows it on return and brings the server draft up to date", () => {
    const h = setup();
    h.show("a");
    h.type("refused");
    h.send();
    h.show("b");
    h.state("a", "refused");
    assert.deepEqual(h.composer.unsentTexts(), [{ chatId: "a", text: "refused" }]);
    h.sent.length = 0;
    h.show("a");
    assert.equal(h.composer.text(), "refused");
    assert.ok(h.sent.some(entry => entry.command === "chat/draft" && entry.extra?.text === "refused"));
  });

  it("keeps an unconfirmed text when the connection was lost while away", () => {
    const h = setup();
    h.show("a");
    h.type("lost");
    h.send();
    h.show("b");
    h.state("a", "unconfirmed");
    assert.deepEqual(h.composer.unsentTexts(), [{ chatId: "a", text: "lost" }]);
    h.sent.length = 0;
    h.show("a");
    assert.equal(h.composer.text(), "lost");
    assert.ok(h.sent.some(entry => entry.command === "chat/draft" && entry.extra?.text === "lost"));
  });

  it("shows the server's draft on return instead of the stored text", () => {
    const h = setup();
    h.show("a");
    h.type("local");
    h.show("b");
    h.sent.length = 0;
    h.show("a", "from server");
    assert.equal(h.composer.text(), "from server");
    assert.equal(h.sent.some(entry => entry.command === "chat/draft"), false);
  });

  it("keeps a stored text when its chat stopped while away", () => {
    const h = setup();
    h.show("a");
    h.type("kept");
    h.show("b");
    h.frame({ t: "stop/stopped", chatId: "a", recordId: null, draft: { kind: "absent" } } as HostMessage);
    assert.deepEqual(h.composer.unsentTexts(), [{ chatId: "a", text: "kept" }]);
  });
  it("keeps a text the server takes only the beginning of", () => {
    const h = setup();
    const long = `${"x".repeat(100_000)} the end`;
    const drafts = (): unknown[] => h.sent.filter(entry => entry.command === "chat/draft").map(entry => entry.extra?.text);
    h.show("a");
    h.composer.replace(long);
    assert.equal(h.composer.text(), long);
    assert.deepEqual(drafts(), [long.slice(0, 100_000)]);
    h.show("a", long.slice(0, 100_000));
    assert.equal(h.composer.text(), long, "the server's draft is the beginning of it");
    h.show("b");
    assert.deepEqual(h.composer.unsentTexts(), [{ chatId: "a", text: long }]);
    h.show("a", long.slice(0, 100_000));
    assert.equal(h.composer.text(), long);
    assert.equal(h.composer.clear(), true);
    h.composer.handleInput("\x1b[A");
    assert.equal(h.composer.text(), long);
  });

  it("a send is still pending after a quick look at another chat, so it goes out once", () => {
    const h = setup();
    const sends = (): number => h.sent.filter(entry => entry.command === "chat/send").length;
    h.show("a");
    h.type("once");
    h.send();
    h.show("b");
    h.type("other");
    h.show("a", "once");
    h.send();
    assert.equal(sends(), 1);
    h.state("a", "accepted");
    assert.equal(h.composer.text(), "");
    h.send();
    assert.equal(sends(), 1);
  });
});
