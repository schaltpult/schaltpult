// Task 2C: the chat mount shows legacy frames through the message bar. Runs the
// compiled renderer on the shared fake DOM (never a private stub).

import assert from "node:assert/strict";
import * as path from "node:path";
import { Element, loadWebviewModule, minimalContext, renderer } from "./support/fakeDom.js";
import { barButton, barEntries, barLine, barMarkers, messageBar } from "./support/messageBarDom.js";
import type { MessageBarHandle } from "../src/webview/messageView.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import { optionFailure, raiseFieldFailure } from "../src/messages/optionFailures.js";
import { createCardObserver, stalledKey, syncAuthMessage, syncRecoveryMessage } from "../src/messages/cardMessages.js";
import { hostStatusSink } from "../src/messages/deliveryMessages.js";

type R = ReturnType<typeof renderer>;

const OPTIONS = {
  source: "configOptions",
  options: [
    { id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
    { id: "model", name: "Model", category: "model", currentValue: "x",
      values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
  ],
};

/** The host's center, publishing straight into the renderer. */
function hostFor(r: R) {
  return createMessageCenter({
    now: () => 1000,
    dismissals: { has: () => false, add: () => undefined },
    publish: (frame) => { r.receive(frame); },
  });
}

function chat(r: R, chatId = "c"): void {
  r.receive({ t: "view", view: "show-chat", chatId, cwd: "/ws", bannerTitle: "demo-agent", sessionOptions: OPTIONS, usage: null });
}

function pickerOf(r: R, configId: string): Element {
  const control = r.root.find((e) => e.classList.contains("model-picker") && e.dataset.configId === configId);
  assert.ok(control, `missing picker for ${configId}`);
  return control!;
}

function chooseOption(r: R, configId: string, label: string): void {
  const row = pickerOf(r, configId).querySelectorAll(".model-picker-option")
    .find((option) => option.querySelector(".model-picker-option-label")?.textContent === label);
  assert.ok(row, `missing option ${label} for ${configId}`);
  row!.click();
}

const appendNotice = (r: R, id: string, text: string, tone: "error" | "warning" | "none" = "error"): void =>
  r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id, text, ...(tone !== "none" ? { tone } : {}) } } });

const turn = (r: R, phase: string): void =>
  r.receive({ t: "turn", chatId: "c", phase, ready: true, identity: { generation: 1, turnToken: 1 } });

describe("message bar in the chat mount (2C)", () => {
  describe("placement", () => {
    it("is the last child of the root on the welcome view and on a chat, after [data-role='bottom']", () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "A" }] });
      assert.equal(r.root.children.at(-1)!.dataset.role, "message-bar");
      chat(r);
      const roles = r.root.children.map((c) => c.dataset.role);
      assert.equal(roles.at(-1), "message-bar");
      assert.equal(roles.at(-2), "bottom", "a sibling after bottom, not a child of that scroll container");
      assert.equal(messageBar(r.root)!.parent, r.root);
      // A late append into the root does not leave the bar in the middle.
      r.receive({ t: "close/confirm", chatId: "other" });
      r.receive({ t: "remove/confirm-card", agentName: "a", liveChats: 0 });
      assert.equal(r.root.children.at(-1)!.dataset.role, "message-bar");
    });

    it("exists once per mount and says nothing while quiet", () => {
      const r = renderer(false);
      chat(r);
      assert.equal(r.root.querySelectorAll("[data-role='message-bar']").length, 1);
      assert.equal(barLine(r.root), undefined);
    });
  });

  describe("unscoped notice", () => {
    it("shows as a transient bar entry and no longer as a host-notice card", () => {
      const r = renderer(false);
      r.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "A" }] });
      r.receive({ t: "notice", code: "overview.announcement", text: "Added to workspace settings" });
      assert.equal(r.root.find((e) => e.dataset.role === "host-notice"), undefined);
      assert.equal(barLine(r.root)?.text, "Added to workspace settings");
      assert.equal(barLine(r.root)?.scope, "App · ");
      // The next notice replaces it in place.
      r.receive({ t: "notice", code: "overview.announcement", text: "Second" });
      assert.deepEqual(barEntries(r.root).length, 0, "transient entries are not Current entries");
      assert.equal(barLine(r.root)?.text, "Second");
    });
  });

  describe("option failures", () => {
    it("host option message: an entry with the old text and a marker on the picker; the host's clear drops both", () => {
      const r = renderer(false);
      chat(r);
      const host = hostFor(r);
      chooseOption(r, "mode", "Build");
      raiseFieldFailure(host, optionFailure("c", "mode", "Mode", "rejected by agent"));
      r.receive({ t: "option-error", chatId: "c", optionName: "Mode", reason: "rejected by agent" });
      assert.equal(barLine(r.root)?.text, "Couldn't set Mode: rejected by agent. Reverted.");
      assert.equal(barLine(r.root)?.scope, "Mode picker · ");
      assert.deepEqual(barEntries(r.root), ["Mode picker · Couldn't set Mode: rejected by agent. Reverted."]);
      const marker = barMarkers(r.root)[0]!;
      const mode = pickerOf(r, "mode");
      assert.equal(marker.parent!.children.indexOf(marker), mode.parent!.children.indexOf(mode) + 1);
      assert.equal(r.root.find((e) => e.classList.contains("opt-error")), undefined, "no text in the status bar");
      assert.equal(mode.querySelector(".model-picker-input")!.value, "Ask", "the rollback is unchanged");

      host.clear("option-rejected:c");
      assert.equal(barLine(r.root), undefined, "the host's clear drops the entry");
      assert.equal(barMarkers(r.root).length, 0);
    });

    it("option-error for another chat does not roll back this chat's pending pick", () => {
      const r = renderer(false);
      chat(r);
      chooseOption(r, "mode", "Build");
      r.receive({ t: "option-error", chatId: "other", optionName: "Mode", reason: "x" });
      assert.equal(barLine(r.root), undefined);
      assert.equal(pickerOf(r, "mode").querySelector(".model-picker-input")!.value, "Build",
        "the other chat's rollback never touches this pick");
    });
  });

  describe("records: toned timeline rows and crash rows", () => {
    it("a toned notice row keeps its row and gets a Jump to entry that scrolls to it and withdraws", () => {
      const r = renderer(false);
      chat(r);
      appendNotice(r, "n1", "prompt failed: boom");
      const row = r.rows().find((e) => e.dataset.id === "n1")!;
      assert.ok(row, "the timeline row is unchanged");
      assert.equal(row.textContent, "prompt failed: boom");
      assert.equal(barLine(r.root)?.text, "prompt failed: boom");
      assert.deepEqual(barEntries(r.root), ["prompt failed: boom"], "a record is a Current entry");
      const jump = barButton(r.root, "Jump to")!;
      assert.ok(jump, "the Jump to action");
      jump.click();
      assert.equal(row.scrollCalls.length, 1, "scrolled to the row");
      assert.equal(row.scrollCalls[0]!.block, "center");
      assert.equal(barLine(r.root), undefined, "the user went there: the entry is withdrawn");
    });

    it("a crash row earns no entry of its own: the host raises one sticky recovery message", () => {
      const r = renderer(false);
      chat(r);
      r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "crash", id: "x1", text: "tail" } } });
      assert.equal(barLine(r.root), undefined, "the adapter derives nothing from the crash row any more");
      r.receive({
        t: "message/set",
        message: {
          key: "agent.crashed:c", code: "agent.crashed", scope: { kind: "chat", chatId: "c" },
          severity: "error", lifetime: "sticky", text: "Agent process exited unexpectedly",
          detail: "tail", needsAction: true, dismissible: false, createdAt: 1, owner: "host",
          anchor: { kind: "timeline", rowId: "x1" },
        },
      });
      assert.equal(barLine(r.root)?.text, "Agent process exited unexpectedly");
      r.receive({ t: "message/clear", key: "agent.crashed:c" });
      assert.equal(barLine(r.root), undefined, "the host withdraws it when the chat reconnects");
    });

    it("a record the host raised for a row (raised) gets its entry from the host, with a working Jump to", () => {
      const r = renderer(false);
      chat(r);
      r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id: "n9", text: "The agent reported an error.", tone: "error", subLine: "rate limit", raised: true } } });
      assert.equal(barLine(r.root), undefined, "a raised row derives no entry here");
      r.receive({
        t: "message/set",
        message: {
          key: "agent.error:c:1:abc", code: "agent.error", scope: { kind: "chat", chatId: "c" },
          severity: "error", lifetime: "record", text: "The agent reported an error.", detail: "rate limit",
          dismissible: false, createdAt: 1, owner: "host", anchor: { kind: "timeline", rowId: "n9" },
        },
      });
      assert.equal(barLine(r.root)?.text, "The agent reported an error.");
      const row = r.rows().find((e) => e.dataset.id === "n9")!;
      barButton(r.root, "Jump to")!.click();
      assert.equal(row.scrollCalls.length, 1, "scrolled to the row");
      assert.equal(barLine(r.root), undefined, "the user went there: the entry leaves the bar");
    });

    it("a notice row without a tone gets no entry", () => {
      const r = renderer(false);
      chat(r);
      appendNotice(r, "n1", "plain", "none");
      assert.equal(barLine(r.root), undefined);
    });

    it("a chat-scoped notice frame with a tone keeps its row and gets a record entry with a working anchor", () => {
      const r = renderer(false);
      chat(r);
      r.receive({ t: "notice", code: "recovery.restart-stale", chatId: "c", tone: "warning", text: "Nothing was restarted." });
      const row = r.rows().find((e) => e.classList.contains("notice"))!;
      assert.equal(row.textContent, "Nothing was restarted.");
      assert.equal(barLine(r.root)?.text, "Nothing was restarted.");
      barButton(r.root, "Jump to")!.click();
      assert.equal(row.scrollCalls.length, 1);
    });

    it("the next turn starting ends the record's current life", () => {
      const r = renderer(false);
      chat(r);
      turn(r, "idle");
      appendNotice(r, "n1", "prompt failed: boom");
      assert.equal(barLine(r.root)?.text, "prompt failed: boom");
      turn(r, "running");
      assert.equal(barLine(r.root), undefined);
    });

    it("a removed row takes its entry with it", () => {
      const r = renderer(false);
      chat(r);
      appendNotice(r, "n1", "prompt failed: boom");
      r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "remove", id: "n1" } });
      assert.equal(barLine(r.root), undefined);
    });

    it("a replay that no longer holds the row drops the entry; one that does keeps it", () => {
      const r = renderer(false);
      chat(r);
      appendNotice(r, "n1", "kept");
      r.receive({ t: "notice", code: "recovery.retry-failed", chatId: "c", tone: "error", text: "local only" });
      assert.equal(barEntries(r.root).length, 2);
      r.receive({ t: "snapshot", chatId: "c", rev: 5, items: [{ type: "notice", id: "n1", text: "kept", tone: "error" }] });
      assert.deepEqual(barEntries(r.root), ["kept"]);
    });
  });

  // 4D: the cards stay in the renderer, but their headlines are host messages: the host
  // raises them from the same facts it projects the cards from (see cardMessages.test.ts).
  describe("cards", () => {
    it("recovery: a sticky entry with the card's headline and Go to; gone with the card", () => {
      const r = renderer(false);
      chat(r);
      const sink = hostStatusSink(hostFor(r));
      const frame = { t: "recovery", chatId: "c", kind: "gone", agentName: "claude", agentDisplayName: "Claude", cwd: "/ws" } as const;
      r.receive(frame);
      syncRecoveryMessage(sink, "c", { kind: "gone", agent: "Claude", cwd: "/ws" });
      assert.equal(barLine(r.root)?.text, "This session is no longer available. Start a new session to continue.");
      assert.ok(r.root.find((e) => e.dataset.role === "recovery-card"), "the card is unchanged");
      const goTo = barButton(r.root, "Go to")!;
      assert.ok(goTo);
      goTo.click();
      assert.equal(r.document.activeElement?.tag, "button", "focus moved into the card");
      r.receive({ ...frame, kind: "none" });
      syncRecoveryMessage(sink, "c", { kind: "none", agent: "Claude", cwd: "/ws" });
      assert.equal(barLine(r.root), undefined);
    });

    it("the client derives no card headline of its own: a card frame alone adds no bar entry", () => {
      const r = renderer(false);
      chat(r);
      turn(r, "running");
      r.receive({ t: "recovery", chatId: "c", kind: "gone", agentName: "claude", agentDisplayName: "Claude", cwd: "/ws" });
      r.receive({ t: "auth", chatId: "c", state: "waiting-pick", methods: [{ id: "m", name: "Login", type: "agent" }] });
      r.receive({ t: "restart", chatId: "c", agentName: "claude", agentDisplayName: "Claude", cwd: "/ws", confirmRestart: true });
      r.receive({ t: "turn-health", chatId: "c", dismissed: false, health: { thresholdSeconds: 300, secondsSinceProgress: 450 } });
      assert.equal(barLine(r.root), undefined);
    });

    it("restart: an entry while the confirmation shows", () => {
      const r = renderer(false);
      chat(r);
      turn(r, "running");
      const cards = createCardObserver({ sink: hostStatusSink(hostFor(r)), recoveryKindOf: () => "none" });
      const frame = { t: "restart", chatId: "c", agentName: "claude", agentDisplayName: "Claude", cwd: "/ws", confirmRestart: true } as const;
      r.receive(frame);
      cards.observe(frame);
      assert.equal(barLine(r.root)?.text, "Restart Claude in /ws? The running turn stops immediately.");
      const unarmed = { t: "restart", chatId: "c", agentName: "claude", agentDisplayName: "Claude", cwd: "/ws" } as const;
      r.receive(unarmed);
      cards.observe(unarmed);
      assert.equal(barLine(r.root), undefined);
    });

    it("auth: an entry with the card's title, removed when the state is none", () => {
      const r = renderer(false);
      chat(r);
      const sink = hostStatusSink(hostFor(r));
      r.receive({ t: "auth", chatId: "c", state: "waiting-pick", methods: [{ id: "m", name: "Login", type: "agent" }] });
      syncAuthMessage(sink, "c", { state: "waiting-pick" });
      assert.equal(barLine(r.root)?.text, "Sign-in required. Choose a method:");
      assert.ok(barButton(r.root, "Go to"));
      r.receive({ t: "auth", chatId: "c", state: "none", methods: [] });
      syncAuthMessage(sink, "c", { state: "none" });
      assert.equal(barLine(r.root), undefined);
    });

    it("turn-health: the host's dismissible entry; its dismiss goes to the host as message/dismiss; the card stays until the host's frame hides it", () => {
      const r = renderer(false);
      chat(r);
      turn(r, "running");
      const host = hostFor(r);
      r.receive({ t: "turn-health", chatId: "c", dismissed: false, health: { thresholdSeconds: 300, secondsSinceProgress: 450 } });
      const raised = host.raise("turn.stalled", { kind: "chat", chatId: "c" }, { secondsSinceProgress: 450, thresholdSeconds: 300 }, {
        key: stalledKey("c"), episode: 11, anchor: { kind: "card", cardId: "stalled-card" },
      })!;
      const sentence = "No agent activity for 450s (inactivity warning after 300s). The agent may still be working — this is not proof of a problem.";
      assert.equal(barLine(r.root)?.text, sentence);
      assert.ok(r.root.find((e) => e.dataset.role === "stalled-card"), "the card stays");
      const before = r.sent.length;
      const dismiss = messageBar(r.root)!.find((e) => e.dataset.fid?.startsWith(`line:${raised.key}`) === true && e.dataset.fid.endsWith(":dismiss"))!;
      dismiss.click();
      const intent = r.sent.slice(before).find((m) => m.command === "message/dismiss")!;
      assert.equal(JSON.stringify(intent), JSON.stringify({ command: "message/dismiss", key: stalledKey("c"), episode: 11 }));
      // The host marks the chat's episode dismissed and tells the card.
      r.receive({ t: "turn-health", chatId: "c", dismissed: true, health: { thresholdSeconds: 300, secondsSinceProgress: 450 } });
      assert.equal(r.root.find((e) => e.dataset.role === "stalled-card"), undefined);
    });

    it("turn-health ends with the host's clear", () => {
      const r = renderer(false);
      chat(r);
      turn(r, "running");
      const host = hostFor(r);
      host.raise("turn.stalled", { kind: "chat", chatId: "c" }, { secondsSinceProgress: 450, thresholdSeconds: 300 }, { key: stalledKey("c"), episode: 11 });
      r.receive({ t: "turn-health", chatId: "c", dismissed: false, health: null });
      host.clear(stalledKey("c"));
      assert.equal(barLine(r.root), undefined);
    });
  });

  describe("an injected bar", () => {
    it("is used as given: the mount adds no bar of its own and clears its entries on dispose", () => {
      const dom = minimalContext();
      const view = loadWebviewModule(dom.context, path.resolve(__dirname, "../src/webview/messageView.js")) as {
        createMessageBarHandle(options: { mount: Element }): MessageBarHandle;
      };
      const { mountChatView } = loadWebviewModule(dom.context, path.resolve(__dirname, "../src/webview/chatMount.js")) as {
        mountChatView(options: {
          root: Element;
          bridge: { post(m: unknown): void; subscribe(l: (m: unknown) => void): () => void; ready(): void };
          messages?: MessageBarHandle;
        }): { dispose(): void };
      };
      const shellMount = dom.mountPoint("shell-bar");
      const bar = view.createMessageBarHandle({ mount: shellMount });
      const root = dom.mountPoint("chat-column");
      let listener: (m: unknown) => void = () => undefined;
      const mounted = mountChatView({
        root,
        bridge: { post: () => undefined, subscribe: (l) => { listener = l; return () => undefined; }, ready: () => undefined },
        messages: bar,
      });
      listener({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent", sessionOptions: OPTIONS, usage: null });
      assert.equal(messageBar(root), undefined, "nothing mounted into the chat root");
      assert.equal(root.children.at(-1)!.dataset.role, "bottom");
      assert.ok(messageBar(shellMount), "the shell's bar is the one bar");

      const host = createMessageCenter({
        now: () => 1000,
        dismissals: { has: () => false, add: () => undefined },
        publish: (frame) => { listener(frame); },
      });
      raiseFieldFailure(host, optionFailure("c", "mode", "Mode", "no"));
      assert.equal(barLine(shellMount)?.text, "Couldn't set Mode: no. Reverted.");
      assert.equal(barMarkers(root).length, 1, "the picker still gets its marker from the shared bar");

      mounted.dispose();
      assert.equal(barLine(shellMount), undefined, "the mount withdrew what it raised");
      assert.ok(messageBar(shellMount), "and left the shell's bar in place");
    });
  });
});
