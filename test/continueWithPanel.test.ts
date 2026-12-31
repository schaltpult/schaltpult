// "Continue with another agent" in the shared webview: the View menu action,
// the panel's choices and warning, and the authoritative draft frame.

import assert from "node:assert/strict";
import { CONTINUE_WITH_COPY } from "../src/presentation/continueWith.js";
import { MAX_DRAFT_TEXT_LENGTH } from "../src/domain/wireLimits.js";
import { messageText } from "../src/messages/catalog.js";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { byRole, minimalContext, requireByRole, typeInto, type Element } from "./support/fakeDom.js";

const NOT_CONNECTED = CONTINUE_WITH_COPY.notConnected;

function mount(options: { connection?: string; messages?: boolean } = {}) {
  const env = minimalContext();
  if (options.connection !== undefined) env.root.dataset.connection = options.connection;
  const harness = mountChatViewHarness({
    env,
    root: env.mountPoint("chat-mount"),
    prime: { t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" },
  });
  if (options.messages !== false) {
    harness.view.update({
      t: "snapshot", chatId: "c1", rev: 1,
      items: [{ type: "user", id: "u1", text: "hello" }],
    });
  }
  return { env, root: harness.root, view: harness.view, sent: harness.sent };
}

afterEach(disposeChatMounts);

function menuAction(root: Element, role: string): void {
  const menu = byRole(root, "view-menu");
  assert.ok(menu, "the View menu is mounted");
  if (menu!.hidden) byRole(root, "view-menu-toggle")!.click();
  byRole(root, role)!.click();
}

function openPanel(root: Element): Element {
  menuAction(root, "continue-with");
  return requireByRole(root, "continue-with-panel", "the Continue with panel opened");
}

describe("Continue with another agent panel", () => {
  it("offers only the chat's View menu action when there are messages", () => {
    const empty = mount({ messages: false });
    menuAction(empty.root, "continue-with");
    assert.equal(byRole(empty.root, "continue-with-panel"), undefined);
    assert.equal(empty.sent.some(message => message.command === "chat/continue-options"), false);
  });

  it("asks for the agents, shows the warning for the chosen one and submits the chosen scope", () => {
    const m = mount({ connection: "live" });
    const panel = openPanel(m.root);
    assert.equal(requireByRole(panel, "continue-status").textContent, CONTINUE_WITH_COPY.loading);
    assert.equal(requireByRole(panel, "continue-with-submit").disabled, true);
    assert.deepEqual(
      m.sent.filter(message => message.command === "chat/continue-options").map(message => ({ chatId: message.chatId })),
      [{ chatId: "c1" }],
    );
    assert.equal(byRole(m.root, "timeline")!.getAttribute("inert"), "");

    m.view.update({
      t: "continue-options", chatId: "c1",
      agents: [
        { name: "two", displayName: "Agent Two" },
        { name: "three", displayName: "Agent Three" },
      ],
    });
    const agent = requireByRole(panel, "continue-agent");
    assert.equal(agent.children.filter(child => child.tag === "option").length, 2);
    assert.equal(agent.value, "two");
    assert.equal(requireByRole(panel, "continue-with-submit").disabled, false);
    const warning = requireByRole(panel, "continue-warning");
    assert.equal(warning.hidden, false);
    assert.equal(warning.textContent, CONTINUE_WITH_COPY.warning({ agent: "Agent Two" }));
    assert.equal(requireByRole(panel, "continue-status").hidden, true);

    agent.value = "three";
    agent.dispatch("change");
    assert.equal(warning.textContent, CONTINUE_WITH_COPY.warning({ agent: "Agent Three" }));

    const amount = requireByRole(panel, "continue-amount");
    assert.equal(amount.value, "whole");
    amount.value = "last";
    requireByRole(panel, "continue-with-submit").click();
    assert.deepEqual(
      m.sent.filter(message => message.command === "chat/continue-with").map(message => ({
        chatId: message.chatId, agent: message.agent, scope: message.scope,
      })),
      [{ chatId: "c1", agent: "three", scope: "last" }],
    );
    assert.equal(byRole(m.root, "continue-with-panel"), undefined, "the panel closes on submit");
    assert.equal(byRole(m.root, "timeline")!.getAttribute("inert"), null);
  });

  it("says when no other agent exists and keeps Continue disabled", () => {
    const m = mount({ connection: "live" });
    const panel = openPanel(m.root);
    m.view.update({ t: "continue-options", chatId: "c1", agents: [] });
    assert.equal(requireByRole(panel, "continue-status").textContent, CONTINUE_WITH_COPY.empty);
    assert.equal(requireByRole(panel, "continue-with-submit").disabled, true);
    assert.equal(requireByRole(panel, "continue-warning").hidden, true);
    requireByRole(panel, "continue-with-submit").click();
    assert.equal(m.sent.some(message => message.command === "chat/continue-with"), false);
  });

  it("says the connection is gone while waiting and asks again when it returns", () => {
    const m = mount({ connection: "reconnecting" });
    m.view.setConnectionLive(false);
    const panel = openPanel(m.root);
    const status = (): string => requireByRole(panel, "continue-status").textContent;
    const requests = (): number => m.sent.filter(message => message.command === "chat/continue-options").length;
    assert.equal(status(), NOT_CONNECTED);
    assert.equal(requests(), 0);

    m.env.root.dataset.connection = "live";
    m.view.setConnectionLive(true);
    assert.equal(status(), CONTINUE_WITH_COPY.loading);
    assert.equal(requests(), 1);
  });

  it("closes on Escape and returns focus to the message box", () => {
    const m = mount({ connection: "live" });
    const panel = openPanel(m.root);
    panel.dispatch("keydown", { key: "Escape" });
    assert.equal(byRole(m.root, "continue-with-panel"), undefined);
    assert.equal(m.env.document.activeElement, byRole(m.root, "composer-input"));
  });

  it("joins the arriving conversation before typed text, keeps the caret in it and reports the joined draft", () => {
    const m = mount({ connection: "live" });
    const input = byRole(m.root, "composer-input")!;
    m.view.update({
      t: "chat-attachments", chatId: "c1", supported: true,
      attachments: [{ id: "a1", name: "notes.txt", size: 3 }],
    });
    assert.ok(m.root.find(el => el.classList.contains("attachment-chip")), "an attachment chip is shown");
    typeInto(input, "my note");
    input.selectionStart = 3;
    input.selectionEnd = 3;

    const conversation = "# Chat\n\n## You\n\nhello\n";
    const prefix = "# Chat\n\n## You\n\nhello\n\n";
    m.view.update({ t: "draft-recovered", chatId: "c1", text: conversation, source: "continue" });

    assert.equal(input.value, `${prefix}my note`);
    assert.equal(input.selectionStart, prefix.length + 3);
    assert.equal(input.selectionEnd, prefix.length + 3);
    const drafts = m.sent.filter(message => message.command === "chat/draft").map(message => message.text);
    assert.equal(drafts.at(-1), `${prefix}my note`);
    assert.ok(m.root.find(el => el.classList.contains("attachment-chip")), "the attachment stays");
  });

  it("puts only the conversation into an empty box, with the caret at its end", () => {
    const m = mount({ connection: "live" });
    const input = byRole(m.root, "composer-input")!;
    const conversation = "# Chat\n\n## You\n\nhello\n";
    m.view.update({ t: "draft-recovered", chatId: "c1", text: conversation, source: "continue" });
    assert.equal(input.value, conversation);
    assert.equal(input.selectionStart, conversation.length);
    assert.equal(input.selectionEnd, conversation.length);
    const drafts = m.sent.filter(message => message.command === "chat/draft").map(message => message.text);
    assert.equal(drafts.at(-1), conversation);
  });

  it("keeps the user's draft and reports it when the two together exceed the cap", () => {
    const m = mount({ connection: "live" });
    const input = byRole(m.root, "composer-input")!;
    const local = "y".repeat(MAX_DRAFT_TEXT_LENGTH - 90_000 + 1);
    typeInto(input, local);
    const draftsBefore = m.sent.filter(message => message.command === "chat/draft").length;
    m.view.update({ t: "draft-recovered", chatId: "c1", text: "x".repeat(90_000), source: "continue" });

    assert.equal(input.value, local, "the user's text is unchanged");
    const drafts = m.sent.filter(message => message.command === "chat/draft");
    assert.equal(drafts.length, draftsBefore + 1, "the kept draft is reported back");
    assert.equal(drafts.at(-1)?.text, local);
    const notice = m.root.find(el => el.dataset.role === "row-notice");
    assert.ok(notice, "the draft-exists notice is shown");
    assert.equal(notice.textContent, messageText("continue.draft-exists", { limit: MAX_DRAFT_TEXT_LENGTH }));
  });

  it("a restore tail still leaves newer typing alone", () => {
    const m = mount({ connection: "live" });
    const input = byRole(m.root, "composer-input")!;
    typeInto(input, "typing now");
    m.view.update({ t: "draft-recovered", chatId: "c1", text: "from restore", source: "restore" });
    assert.equal(input.value, "typing now");
  });
});
