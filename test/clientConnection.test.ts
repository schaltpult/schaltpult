// The shared client core without any DOM: a fake socket, HTTP and clock drive
// connect, install, gap, loss of a send, supersession and a revoked session.

import assert from "node:assert/strict";
import { createChildFrameClassifier } from "../src/client/childFrames.js";
import { createCommandBridge } from "../src/client/commandBridge.js";
import { createConnection, createConnectionRecord } from "../src/client/connection.js";
import { createLocalStatus } from "../src/client/localMessages.js";
import { createNavigation } from "../src/client/navigation.js";
import { SOCKET_OPEN, type ClientResponse, type SocketEvents } from "../src/client/ports.js";
import { createReceiptsFeature } from "../src/client/receipts.js";
import { createLocalDraft, createRevisionTracker } from "../src/client/resumeInstall.js";
import { createRevisionHandoff } from "../src/client/revisionHandoff.js";
import { createTabLifecycleFeature } from "../src/client/tabLifecycle.js";
import type { ViewSessionState } from "../src/client/viewSessionState.js";
import type { UserMessage } from "../src/messages/model.js";
import { createEmitter } from "../src/util/emitter.js";
import { receiptsFeatureCtx } from "./support/receiptsFeatureFixture.js";
import { settle } from "./support/ticks.js";

type Frame = Record<string, unknown>;

class FakeSocket {
  readyState = SOCKET_OPEN;
  readonly sent: Frame[] = [];
  constructor(private readonly events: SocketEvents) {}
  send(data: string): void { this.sent.push(JSON.parse(data) as Frame); }
  close(): void { this.drop(1000); }
  drop(code: number): void { this.readyState = 3; this.events.close(code); }
  receive(frame: Frame): void { this.events.message(JSON.stringify(frame)); }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const rendered: Frame[] = [];
  const shown: string[] = [];
  const timers = new Map<number, { at: number; run: () => void }>();
  let clock = 0;
  let nextTimer = 0;
  let sessionStatus = 200;
  let composer: string | undefined = "";
  const bar = new Map<string, UserMessage>();
  const messages = {
    set: (message: UserMessage) => { bar.set(message.key, message); },
    clear: (key: string) => { bar.delete(key); },
    entries: () => [...bar.values()],
  };
  const storage = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  const session: ViewSessionState = {
    selection: { kind: "present", projectId: "p1", canonicalDir: "/p" },
    currentChatId: undefined, currentChildId: undefined, restoring: false, awaitingNextInput: false,
  };
  const http = async (): Promise<ClientResponse> => ({ ok: sessionStatus === 200, status: sessionStatus, json: async () => ({}) });
  const connection = createConnectionRecord();
  const localStatus = createLocalStatus(messages);
  const localDraft = createLocalDraft();
  const bridge = createEmitter<[unknown]>({ snapshot: false });
  bridge.on(frame => { rendered.push(frame as Frame); });
  const show = (state: "connecting" | "authorized" | "unauthorized" | "disconnected"): void => { connection.state = state; shown.push(state); };
  const noop = (): void => {};
  const navigation = createNavigation();
  let restoreRow: (chatId: string, actionId: string) => void = noop;
  let clearRestoringCalls = 0;
  const rejectedRows: unknown[] = [];
  const receipts = createReceiptsFeature(receiptsFeatureCtx({
    messages, session, localStatus, sessionStorage, bridge,
    createViews: onRestore => {
      restoreRow = onRestore;
      return {
        renderDelivery: noop,
        renderRejected: rows => { rejectedRows.push(...rows); },
        clearRestoring: () => { clearRestoringCalls += 1; },
      };
    },
    composer: { text: () => composer, focusEnd: noop },
    showEnded: () => noop,
    navigation,
    lastOverviewSnapshot: () => connection.lastOverviewSnapshot,
    setDisplay: noop, setSelectionTitle: noop,
    requestRootActivation: chatId => { navigation.request(chatId); return true; },
    disposeChatView: noop, forgetRevision: noop,
    postToHost: message => commands.postToHost(message),
    deliverLocal: message => commands.deliverLocal(message),
  }));
  receipts.mount();
  const commands = createCommandBridge({
    shell: { drawerKey: () => undefined }, localStatus, pendingAuthority: new Map(), localDraft,
    browserActions: { openSafeLink: () => "opened" }, bridge, sessionStorage, session,
    socket: () => connection.socket, ownTabId: () => tab.ownTabId(),
    noteSend: receipts.noteSend, noteOwnAnswer: noop, openSettingsDrawer: noop, openLocation: noop,
    cycleDisplayMode: noop, refuseOfflineLauncherStart: noop, settingsRefusedOffline: noop,
  });
  const tab = createTabLifecycleFeature({
    http, sessionStorage, localStatus, localDraft, session, show,
    timers: {
      now: () => clock,
      schedule: (ms, run) => { timers.set(++nextTimer, { at: clock + ms, run }); return nextTimer; },
      cancel: handle => { timers.delete(handle as number); },
    },
    bootFragment: () => "", clearBootFragment: noop, setConnection: noop, agentManagementOpen: () => false,
    bootProjectHint: null, lastChatKey: "chat", lastProjectKey: "project",
    socket: () => connection.socket, reconnect: () => connection.reconnect,
    setReconnect: machine => { connection.reconnect = machine; },
    chatMounted: () => session.currentChatId !== undefined,
    openSocket: () => client.openSocket(), setDisplay: noop, clearStoredChat: noop, clearStoredProject: noop,
    postToHost: message => commands.postToHost(message),
    applyConnectionGating: noop, refreshFailedGating: noop, resetTransientUi: noop,
    clearProbeFailures: () => client.clearProbeFailures(), noteReceiptsConnectionState: receipts.onConnectionState,
    filesConnectionRestored: noop, showResumeEnded: receipts.showResumeEnded, forgetChat: noop,
    refreshDuplicateButtonState: noop, onCloneTicket: noop, onCloneResult: noop, onCloneExpired: noop,
    renderPendingStrip: noop, scheduleAckMeasure: noop, applySelectionState: noop,
    loadLauncherAgents: async () => {}, renderNoConversationSurface: noop, showRefusal: noop,
    applyConfigurationPreselect: noop, refreshConfiguration: async () => {}, settingsOpen: () => false,
    requestSettingsRead: noop, noteDraft: noop, applyRestoredDraft: noop,
  });
  const client = createConnection({
    http, session, connection, receipts, localDraft, localStatus, show, tabLifecycle: tab,
    timers: {
      now: () => clock,
      schedule: (ms, run) => { timers.set(++nextTimer, { at: clock + ms, run }); return nextTimer; },
      cancel: handle => { timers.delete(handle as number); },
    },
    openClientSocket: events => { const socket = new FakeSocket(events); sockets.push(socket); return socket; },
    composerPresented: () => composer !== undefined, onSocketClosed: noop, onDisconnected: noop,
    SHELL_FRAME_HANDLERS: new Map([
      ...tab.frames,
      ...receipts.frames,
      ["stop/stopped", { stage: "early", handle: (frame: Record<string, unknown>) => {
        if (session.currentChatId === frame.chatId) session.currentChatId = undefined;
      } }],
    ]),
    agentsListeners: { emit: noop }, overviewListeners: { emit: noop }, bridgeListeners: bridge,
    applyShellSelection: noop, clearStoredChat: noop, announceOverview: noop, showRefusedNotice: noop,
    search: { renderResults: noop, focusAfterRootReveal: noop }, hostMessages: { apply: () => false }, shell: { messages },
    attention: { noteFrame: () => noop, takeFocusAfterOtherAnswer: () => false, focusIsStranded: () => false, focusLosingAnswerTarget: noop },
    ack: { beginPresentation: noop, ackedRevision: () => -1, noteRenderedFrame: noop },
    navigation,
    launcher: { isStarting: () => false, hasPendingStart: () => false, setStarting: noop, reopenAfterFailure: () => true },
    chatView: () => session.currentChatId,
    viewPresentation: {
      present: record => {
        if (record.view === "show-chat") {
          navigation.settle(String(record.chatId));
          session.currentChatId = String(record.chatId);
          return "continue";
        }
        if (record.view === "welcome") {
          if (!session.currentChatId) return "stop";
          session.currentChatId = undefined;
          session.currentChildId = undefined;
          return "continue";
        }
        return "continue";
      },
    },
    revisionHandoff: createRevisionHandoff({ revisions: createRevisionTracker(), childFrames: createChildFrameClassifier() }),
    postToHost: message => commands.postToHost(message),
    chatHead: { noteFrame: noop, syncControls: noop, bindTranscriptEdge: noop },
  });
  const socket = (): FakeSocket => sockets.at(-1)!;
  return {
    connection, session, sockets, rendered, shown, bar, commands, client, socket, navigation, rejectedRows,
    restore: (chatId: string, actionId: string) => restoreRow(chatId, actionId),
    clearRestoringCalls: () => clearRestoringCalls,
    setComposer: (text: string) => { composer = text; },
    setSessionStatus: (status: number) => { sessionStatus = status; },
    advance(ms: number) {
      clock += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= clock) { timers.delete(id); timer.run(); }
    },
    connect() {
      tab.startAuthorized();
      socket().receive({ type: "session/status", status: "authorized", tabId: "tab-1" });
    },
    present(rev = 1) {
      socket().receive({ t: "view", view: "show-chat", chatId: "c1" });
      socket().receive({ t: "snapshot", chatId: "c1", rev, items: [] });
    },
  };
}

describe("shared client connection without a DOM", () => {
  it("binds its project, becomes live on the first base and forwards frames", () => {
    const t = setup();
    t.connect();
    assert.deepEqual(t.socket().sent, [{ command: "webview/ready", projectId: "p1" }]);
    assert.equal(t.client.connectionIsLive(), false);
    t.present();
    assert.equal(t.client.connectionIsLive(), true);
    assert.deepEqual(t.rendered.map(frame => frame.t), ["view", "snapshot"]);
  });

  it("leaves for good: the server's close ends the release and nothing reconnects", async () => {
    const t = setup();
    t.connect();
    t.present();
    let left = false;
    const leaving = t.client.release("p1").then(() => { left = true; });
    assert.deepEqual(t.socket().sent.at(-1), { command: "tab/release", projectId: "p1" });
    await settle();
    assert.equal(left, false, "the place is not free before the server answered");
    t.socket().drop(1000);
    await leaving;
    t.advance(60_000);
    await settle();
    assert.equal(t.sockets.length, 1);
    assert.equal(t.bar.size, 0, "no word about a lost connection");
  });

  it("does not wait forever for a server that never answers the release", async () => {
    const t = setup();
    t.connect();
    t.present();
    const leaving = t.client.release("p1");
    t.advance(1_000);
    await leaving;
    assert.equal(t.socket().readyState, 3);
    assert.equal(t.sockets.length, 1);
  });

  it("drops a duplicate op and asks for one resync per gap", () => {
    const t = setup();
    t.connect();
    t.present(1);
    for (const rev of [2, 2, 5, 6]) t.socket().receive({ t: "op", chatId: "c1", rev });
    assert.equal(t.rendered.filter(frame => frame.t === "op").length, 1);
    assert.deepEqual(t.socket().sent.filter(frame => frame.command === "chat/resync"), [{ command: "chat/resync", chatId: "c1", projectId: "p1" }]);
  });

  it("releases a pending navigation request before a new socket handles a frame", async () => {
    const t = setup();
    t.connect();
    t.present();
    t.navigation.request("stale");
    t.socket().drop(1006);
    await settle();
    t.advance(250);
    assert.equal(t.navigation.requestedChatId(), undefined, "released with the new socket");
  });

  it("reconnects, resumes the mounted chat and never repeats a lost send", async () => {
    const t = setup();
    t.connect();
    t.present();
    t.setComposer("hello");
    t.commands.postToHost({ command: "chat/send", chatId: "c1", text: "hello" });
    const actionId = t.socket().sent.at(-1)!.actionId;
    assert.equal(typeof actionId, "string");
    t.socket().drop(1006);
    await settle();
    assert.deepEqual(t.rendered.at(-1), { t: "submission-state", chatId: "c1", state: "unconfirmed" });
    t.advance(250);
    assert.equal(t.sockets.length, 2);
    t.socket().receive({ type: "session/status", status: "authorized", tabId: "tab-2" });
    assert.deepEqual(t.socket().sent, [{ command: "webview/ready", projectId: "p1", mountedChatId: "c1" }]);
    t.socket().receive({ t: "snapshot", chatId: "c1", rev: 4, items: [] });
    t.socket().receive({ t: "receipts", receipts: [], rejected: [] });
    assert.deepEqual(t.socket().sent.slice(1), [{ command: "receipt/read", chatId: "c1", actionId, projectId: "p1" }]);
    t.socket().receive({ t: "receipt", chatId: "c1", actionId, outcome: "sent" });
    assert.deepEqual(t.rendered.at(-1), { t: "submission-state", chatId: "c1", state: "accepted" });
    assert.equal(t.sockets.flatMap(socket => socket.sent).filter(frame => frame.command === "chat/send").length, 1);
  });

  it("stops retrying after another tab took over", () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().receive({ t: "tab/superseded" });
    t.socket().drop(1000);
    t.advance(60_000);
    assert.equal(t.sockets.length, 1);
    assert.equal(t.connection.reconnect?.state(), "superseded");
  });

  it("ends in the signed-out state when the session is gone", async () => {
    const t = setup();
    t.connect();
    t.present();
    t.setSessionStatus(401);
    t.socket().drop(1006);
    await settle();
    t.advance(60_000);
    assert.equal(t.shown.at(-1), "unauthorized");
    assert.equal(t.sockets.length, 1);
  });

  it("installs the base for an early stopped frame and applies the queued receipts push", () => {
    const t = setup();
    t.connect();
    t.socket().receive({ t: "stop/stopped", chatId: "c1" });
    assert.equal(t.client.connectionIsLive(), true, "the stopped surface installs the connection");
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c1", actionId: "a2", sequence: 1, count: 1 }] });
    assert.ok(
      t.rejectedRows.some(row => (row as { actionId?: string }).actionId === "a2"),
      "the push arrives after the install and applies",
    );
  });

  it("the stop of another chat before the displayed one is back installs nothing", async () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().drop(1006);
    await settle();
    t.advance(500);
    t.connect();
    t.socket().receive({ t: "stop/stopped", chatId: "other" });
    assert.equal(t.client.connectionIsLive(), false, "the displayed chat has no base yet");
    t.present();
    assert.equal(t.client.connectionIsLive(), true);
  });

  it("installs the base for a welcome without a mounted chat", () => {
    const t = setup();
    t.connect();
    t.socket().receive({ t: "view", view: "welcome" });
    assert.equal(t.client.connectionIsLive(), true, "the launcher surface installs the connection");
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c1", actionId: "a3", sequence: 1, count: 1 }] });
    assert.ok(
      t.rejectedRows.some(row => (row as { actionId?: string }).actionId === "a3"),
      "the push arrives after the install and applies",
    );
  });

  it("cancels a pending restore when another root is activated and does not fire on a later presentation", () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().receive({ t: "overview", snapshot: { cards: [{ chatId: "c2", title: "Two" }] } });
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c2", actionId: "a1", sequence: 1, count: 1 }] });
    t.restore("c2", "a1");
    assert.equal(t.navigation.requestedChatId(), "c2");
    const clears = t.clearRestoringCalls();
    t.navigation.request("c9");
    assert.ok(t.clearRestoringCalls() > clears, "the row leaves its restoring state");
    const from = t.socket().sent.length;
    t.setComposer("");
    t.socket().receive({ t: "view", view: "show-chat", chatId: "c2" });
    assert.equal(
      t.socket().sent.slice(from).some(message => message.command === "receipt/restore"),
      false,
      "a later presentation does not fire the superseded restore",
    );
  });

  it("cancels a pending restore when its activation is refused", () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().receive({ t: "overview", snapshot: { cards: [{ chatId: "c2", title: "Two" }] } });
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c2", actionId: "a1", sequence: 1, count: 1 }] });
    t.restore("c2", "a1");
    const clears = t.clearRestoringCalls();
    t.socket().receive({ t: "notice", code: "chat.previous-not-live" });
    assert.ok(t.clearRestoringCalls() > clears, "the refused activation releases the row");
    const from = t.socket().sent.length;
    t.setComposer("");
    t.socket().receive({ t: "view", view: "show-chat", chatId: "c2" });
    assert.equal(
      t.socket().sent.slice(from).some(message => message.command === "receipt/restore"),
      false,
      "the refused activation never restores later",
    );
  });

  it("keeps the normal restore path when the requested root is presented", () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().receive({ t: "overview", snapshot: { cards: [{ chatId: "c2", title: "Two" }] } });
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c2", actionId: "a2", sequence: 1, count: 1 }] });
    t.restore("c2", "a2");
    const from = t.socket().sent.length;
    t.setComposer("");
    t.socket().receive({ t: "view", view: "show-chat", chatId: "c2" });
    assert.ok(
      t.socket().sent.slice(from).some(message =>
        message.command === "receipt/restore" && message.chatId === "c2" && message.actionId === "a2"),
      "the confirmed root runs its restore",
    );
  });

  it("keeps a pending restore across an in-place root snapshot of the displayed chat", () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().receive({ t: "overview", snapshot: { cards: [{ chatId: "c2", title: "Two" }] } });
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c2", actionId: "a1", sequence: 1, count: 1 }] });
    t.restore("c2", "a1");
    assert.equal(t.navigation.requestedChatId(), "c2");
    const clears = t.clearRestoringCalls();
    t.socket().receive({ t: "snapshot", chatId: "c1", rev: 4, items: [] });
    assert.equal(t.clearRestoringCalls(), clears, "the displayed chat's root snapshot is not another root presentation");
    const from = t.socket().sent.length;
    t.setComposer("");
    t.socket().receive({ t: "view", view: "show-chat", chatId: "c2" });
    assert.ok(
      t.socket().sent.slice(from).some(message =>
        message.command === "receipt/restore" && message.chatId === "c2" && message.actionId === "a1"),
      "the deferred restore still runs when its root is presented",
    );
  });

  it("cancels a pending restore when a non-target root presentation arrives", () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().receive({ t: "overview", snapshot: { cards: [{ chatId: "c2", title: "Two" }] } });
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c2", actionId: "a1", sequence: 1, count: 1 }] });
    t.restore("c2", "a1");
    const clears = t.clearRestoringCalls();
    t.socket().receive({ t: "view", view: "show-chat", chatId: "c3" });
    assert.ok(t.clearRestoringCalls() > clears, "another root presentation cancels the pending restore");
    const from = t.socket().sent.length;
    t.setComposer("");
    t.socket().receive({ t: "view", view: "show-chat", chatId: "c2" });
    assert.equal(
      t.socket().sent.slice(from).some(message => message.command === "receipt/restore"),
      false,
      "a cancelled restore never fires later",
    );
  });

  it("keeps a pending restore when a welcome leaves no chat presented", () => {
    const t = setup();
    t.connect();
    t.present();
    t.socket().receive({ t: "overview", snapshot: { cards: [{ chatId: "c2", title: "Two" }] } });
    t.socket().receive({ t: "receipts", receipts: [], rejected: [{ chatId: "c2", actionId: "a1", sequence: 1, count: 1 }] });
    t.restore("c2", "a1");
    const clears = t.clearRestoringCalls();
    t.socket().receive({ t: "view", view: "welcome" });
    assert.equal(t.session.currentChatId, undefined, "the welcome clears the presented chat");
    assert.equal(t.clearRestoringCalls(), clears, "a welcome with no chat presented keeps the pending restore");
    const from = t.socket().sent.length;
    t.setComposer("");
    t.socket().receive({ t: "view", view: "show-chat", chatId: "c2" });
    assert.ok(
      t.socket().sent.slice(from).some(message =>
        message.command === "receipt/restore" && message.chatId === "c2" && message.actionId === "a1"),
      "the restore runs when the requested root is presented after the welcome",
    );
  });
});
