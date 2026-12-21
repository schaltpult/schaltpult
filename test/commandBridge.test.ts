// 8F8 (R-3): the command bridge moved out of main.ts. The cases pin the moved
// branches (shell-local no-op, inactivity drawer, offline local answers, the
// captured envelope, send authority and answer authority) without a DOM.

import assert from "node:assert/strict";
import { messageText } from "../src/messages/catalog.js";
import type { StatusSink } from "../src/messages/deliveryMessages.js";
import { createCommandBridge, type CommandBridgeCtx, type CommandSocket } from "../src/webapp/features/commandBridge.js";
import type { PendingAuthority } from "../src/webapp/features/attentionFeature.js";
import type { ProjectSelection, ViewSessionState } from "../src/webapp/viewSessionState.js";
import { pendingActions } from "../src/webapp/resumeToken.js";


function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => { values.clear(); },
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

function openSocket(sent: string[]): CommandSocket {
  return { readyState: WebSocket.OPEN, send: data => { sent.push(data); } };
}

function setup() {
  const sent: string[] = [];
  const local: unknown[] = [];
  const statuses: Array<{ text: string }> = [];
  const openedSettings: string[] = [];
  const notesSent: Array<{ chatId: string | undefined; actionId: string; text: string | undefined }> = [];
  const answers: Record<string, unknown>[] = [];
  const edits: Array<{ chatId: string; text: string }> = [];
  const openedLinks: string[] = [];
  const openedLocations: Record<string, unknown>[] = [];
  let socket: CommandSocket | undefined;
  const session: ViewSessionState = {
    selection: { kind: "absent" },
    currentChatId: undefined,
    currentChildId: undefined,
    restoring: false,
    awaitingNextInput: false,
  };
  let ownTabId: string | undefined;
  const pendingAuthority = new Map<string, PendingAuthority>();
  const cycled: Record<string, unknown>[] = [];
  const refusedLauncherStarts: string[] = [];
  const refusedSettings: Record<string, unknown>[] = [];
  const ctx: CommandBridgeCtx = {
    shell: { drawerKey: () => undefined },
    localStatus: {
      raise: (code, _scope, params) => {
        statuses.push({ text: code === "delivery.failed" ? messageText("delivery.failed", params as { reason: string | undefined; restored: boolean }) : messageText(code as "delivery.not-accepted") });
        return undefined;
      },
      clear: () => false,
    } satisfies StatusSink,
    pendingAuthority,
    localDraft: { edited: (chatId, text) => { edits.push({ chatId, text }); } },
    browserActions: { openSafeLink: url => { openedLinks.push(url); return "opened"; } },
    bridge: { emit: message => { local.push(message); } },
    sessionStorage: memoryStorage(),
    socket: () => socket,
    session,
    ownTabId: () => ownTabId,
    noteSend: (chatId, actionId, text) => { notesSent.push({ chatId, actionId, text }); },
    noteOwnAnswer: message => { answers.push(message); },
    openSettingsDrawer: () => { openedSettings.push("settings"); },
    openLocation: message => { openedLocations.push(message); },
    cycleDisplayMode: raw => { cycled.push(raw); return true; },
    refuseOfflineLauncherStart: () => { refusedLauncherStarts.push("refused"); },
    settingsRefusedOffline: message => { refusedSettings.push(message); },
  };
  return {
    bridge: createCommandBridge(ctx),
    ctx,
    sent,
    local,
    statuses,
    openedSettings,
    cycled,
    notesSent,
    answers,
    edits,
    openedLinks,
    openedLocations,
    refusedLauncherStarts,
    refusedSettings,
    pendingAuthority,
    setSocket: (next: CommandSocket | undefined) => { socket = next; },
    setSelection: (next: ProjectSelection) => { session.selection = next; },
    setCurrentChatId: (next: string | undefined) => { session.currentChatId = next; },
    setCurrentChildId: (next: string | undefined) => { session.currentChildId = next; },
    setOwnTabId: (next: string | undefined) => { ownTabId = next; },
  };
}

describe("8F8 command bridge", () => {
  it("never forwards shell-local commands", () => {
    const f = setup();
    f.setSocket(openSocket(f.sent));
    f.bridge.postToHost({ command: "ui/composer-height", composerHeight: 120 });
    assert.deepEqual(f.sent, []);
  });

  it("hands ui/display-mode to the shell's own store and never to the socket", () => {
    const f = setup();
    f.setSocket(openSocket(f.sent));
    f.bridge.postToHost({ command: "ui/display-mode", kind: "reasoning", mode: "collapsed" });
    assert.equal(f.cycled.length, 1);
    assert.equal(f.cycled[0]!.kind, "reasoning");
    assert.equal(f.cycled[0]!.mode, "collapsed");
    assert.equal(f.cycled[0]!.command, "ui/display-mode");
    // Without a socket the command is still consumed: nothing is refused locally.
    f.setSocket(undefined);
    f.bridge.postToHost({ command: "ui/display-mode", kind: "tool", mode: "show" });
    assert.equal(f.cycled.length, 2);
    assert.equal(f.cycled[1]!.kind, "tool");
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.local, []);
  });

  it("opens the settings drawer for the inactivity signal only outside it", () => {
    const f = setup();
    f.setCurrentChatId("chat-1");
    f.bridge.postToHost({ command: "chat/open-inactivity-settings", chatId: "chat-1" });
    assert.deepEqual(f.openedSettings, ["settings"]);
    f.bridge.postToHost({ command: "chat/open-inactivity-settings", chatId: "chat-2" });
    assert.deepEqual(f.openedSettings, ["settings"]);
  });

  it("hands tool/open-location to the shell's local resolver, never to the socket", () => {
    const f = setup();
    f.setSocket(openSocket(f.sent));
    f.bridge.postToHost({ command: "tool/open-location", chatId: "c1", toolCallId: "t1", locationIndex: 0 });
    assert.equal(f.openedLocations.length, 1);
    assert.equal(f.openedLocations[0]!.toolCallId, "t1");
    assert.deepEqual(f.sent, []);
    f.setSocket(undefined);
    f.bridge.postToHost({ command: "tool/open-location", chatId: "c1", toolCallId: "t1", locationIndex: 0 });
    assert.equal(f.openedLocations.length, 2, "offline, the local open still runs");
    assert.deepEqual(f.local, [], "no local refusal frame is raised for a local open");
  });

  it("records every draft edit locally", () => {
    const f = setup();
    f.bridge.postToHost({ command: "chat/draft", chatId: "chat-1", text: "draft" });
    assert.deepEqual(f.edits, [{ chatId: "chat-1", text: "draft" }]);
    assert.deepEqual(f.sent, []);
  });

  it("releases an offline welcome/click through the launcher feature and sends nothing", () => {
    const f = setup();
    f.bridge.postToHost({ command: "welcome/click", name: "alpha", chatId: "chat-1" });
    assert.deepEqual(f.refusedLauncherStarts, ["refused"]);
    assert.deepEqual(f.sent, []);
    // With an open socket the start is forwarded and no local release runs.
    f.setSocket(openSocket(f.sent));
    f.setSelection({ kind: "present", projectId: "project-1", canonicalDir: "/tmp/project" });
    f.bridge.postToHost({ command: "welcome/click", name: "alpha" });
    assert.equal(f.refusedLauncherStarts.length, 1);
    assert.equal(JSON.parse(f.sent[0]!).command, "welcome/click");
  });

  it("answers an offline send locally and keeps the text", () => {
    const f = setup();
    f.setCurrentChatId("chat-1");
    f.bridge.postToHost({ command: "chat/send", chatId: "chat-1", text: "hello" });
    assert.deepEqual(f.local, [{ t: "submission-state", chatId: "chat-1", state: "refused" }]);
    assert.deepEqual(f.statuses, [{ text: "The server did not accept this message. It is still in the composer." }]);
    assert.deepEqual(f.sent, []);
  });

  it("answers a dropped captured command locally with the project scope", () => {
    const f = setup();
    f.setSelection({ kind: "present", projectId: "project-1", canonicalDir: "/tmp/project" });
    f.bridge.postToHost({ command: "captured/body", chatId: "chat-1", toolCallId: "tool-1", field: "input" });
    assert.deepEqual(f.local, [{
      t: "captured/refused", projectId: "project-1", chatId: "chat-1", toolCallId: "tool-1",
      kind: "raw", reason: "unavailable", field: "input",
    }]);
  });

  it("adds tab/child identity to the captured envelope only", () => {
    const f = setup();
    f.setSocket(openSocket(f.sent));
    f.setSelection({ kind: "present", projectId: "project-1", canonicalDir: "/tmp/project" });
    f.setCurrentChatId("chat-1");
    f.setCurrentChildId("child-1");
    f.setOwnTabId("tab-1");
    f.bridge.postToHost({ command: "captured/body", chatId: "chat-1", toolCallId: "tool-1", field: "input" });
    const frame = JSON.parse(f.sent[0]) as Record<string, unknown>;
    assert.equal(frame.command, "captured/body");
    assert.equal(frame.tabId, "tab-1");
    assert.equal(frame.childId, "child-1");
    assert.equal(frame.projectId, "project-1");
    f.bridge.postToHost({ command: "child/viewport", chatId: "chat-1", childId: "child-1" });
    const viewport = JSON.parse(f.sent[1]) as Record<string, unknown>;
    assert.equal(viewport.tabId, "tab-1");
    assert.equal(viewport.childId, "child-1");
  });

  it("mints the send action and records the pending receipt", () => {
    const f = setup();
    f.setSocket(openSocket(f.sent));
    f.setSelection({ kind: "present", projectId: "project-1", canonicalDir: "/tmp/project" });
    f.setCurrentChatId("chat-1");
    f.bridge.postToHost({ command: "chat/send", chatId: "chat-1", text: "hello" });
    const frame = JSON.parse(f.sent[0]) as Record<string, unknown>;
    assert.equal(frame.command, "chat/send");
    assert.equal(frame.projectId, "project-1");
    assert.equal(typeof frame.actionId, "string");
    assert.equal(f.notesSent.length, 1);
    assert.equal(f.notesSent[0]!.chatId, "chat-1");
    assert.equal(f.notesSent[0]!.text, "hello");
    assert.equal(f.notesSent[0]!.actionId, frame.actionId);
    assert.deepEqual(pendingActions(f.ctx.sessionStorage, "project-1").map(entry => entry.actionId), [frame.actionId]);
    assert.deepEqual(f.answers, [frame]);
  });

  it("echoes the learned answer authority and the frozen child owner", () => {
    const f = setup();
    f.setSocket(openSocket(f.sent));
    f.setSelection({ kind: "present", projectId: "project-1", canonicalDir: "/tmp/project" });
    f.pendingAuthority.set("chat-1", {
      generation: 7,
      requestIds: new Map([["interaction-1", "request-1"]]),
      urlCards: new Map(),
      childIds: new Map([["interaction-1", "child-1"]]),
    });
    f.bridge.postToHost({ command: "chat/permission-answer", chatId: "chat-1", interactionId: "interaction-1", optionId: "allow" });
    const frame = JSON.parse(f.sent[0]) as Record<string, unknown>;
    assert.equal(frame.requestId, "request-1");
    assert.equal(frame.generation, 7);
    assert.equal(frame.childId, "child-1");
    assert.equal(frame.projectId, "project-1");
  });

  it("opens a gesture-bound URL and sends a typed, URL-free result", () => {
    const f = setup();
    f.setSocket(openSocket(f.sent));
    f.setSelection({ kind: "present", projectId: "project-1", canonicalDir: "/tmp/project" });
    f.pendingAuthority.set("chat-1", {
      generation: 3,
      requestIds: new Map(),
      urlCards: new Map([["interaction-1", { url: "https://example.com/x", openable: true }]]),
      childIds: new Map([["interaction-1", "child-1"]]),
    });
    f.bridge.postToHost({ command: "chat/url-open", chatId: "chat-1", interactionId: "interaction-1" });
    assert.deepEqual(f.openedLinks, ["https://example.com/x"]);
    const frame = JSON.parse(f.sent[0]) as Record<string, unknown>;
    assert.equal(frame.command, "chat/url-open-result");
    assert.equal(frame.outcome, "opened");
    assert.equal(frame.generation, 3);
    assert.equal(frame.projectId, "project-1");
    assert.equal(frame.childId, "child-1");
    assert.equal("url" in frame, false);
  });

  it("refuses a URL open without an open socket and delivers the local result", () => {
    const f = setup();
    f.pendingAuthority.set("chat-1", {
      generation: 1,
      requestIds: new Map(),
      urlCards: new Map([["interaction-1", { url: "https://example.com/x", openable: true }]]),
      childIds: new Map(),
    });
    f.bridge.postToHost({ command: "chat/url-open", chatId: "chat-1", interactionId: "interaction-1" });
    assert.deepEqual(f.local, [{
      t: "url-open-result", chatId: "chat-1", interactionId: "interaction-1", ok: false,
      reason: "This link can no longer be opened from this tab.",
    }]);
    assert.deepEqual(f.openedLinks, []);
  });

  it("answers a dropped settings save or remove locally and leaves other commands alone", () => {
    const f = setup();
    f.bridge.postToHost({ command: "settings/save", scope: "global", key: "busySendMode", value: "sendNow", expectedRevision: null });
    f.bridge.postToHost({ command: "settings/remove", scope: "global", key: "logLevel", expectedRevision: "r-log" });
    assert.deepEqual(f.refusedSettings.map(message => message.command), ["settings/save", "settings/remove"]);
    assert.deepEqual(f.sent, [], "no frame reaches the closed socket");

    // Other offline commands keep their own local answers, not this one.
    f.bridge.postToHost({ command: "welcome/click", name: "alpha", chatId: "chat-1" });
    assert.equal(f.refusedLauncherStarts.length, 1);
    assert.equal(f.refusedSettings.length, 2);

    // With an open socket the frame is sent and no local refusal runs.
    f.setSocket(openSocket(f.sent));
    f.bridge.postToHost({ command: "settings/save", scope: "project", key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    assert.equal(f.refusedSettings.length, 2);
    assert.equal(JSON.parse(f.sent[0]!).command, "settings/save");
  });
});
