// Connection-loss transient resets on the real compiled `createApp` with the
// shared fake DOM and a fake fetch/WebSocket transport: a refused or lost root
// activation releases its navigation epoch, a dropped launcher start reopens
// the pre-start launcher without replay, and a dropped settings write stops
// holding its key in flight.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { messageText } from "../src/messages/catalog.js";
import { Element, loadWebviewModule, minimalContext, textOf, type MinimalContext } from "./support/fakeDom.js";
import { settle, until } from "./support/ticks.js";

type WebappApp = { start(): Promise<void> };

type FakeResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
};

type FetchRequest = { url: string; method: string; body: string | undefined };

type SocketHandle = {
  url: string;
  readyState: number;
  sent: string[];
  emitMessage(data: unknown): void;
  emitClose(code: number): void;
};

function fakeResponse(status: number, body: unknown): FakeResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  };
}

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
    clear: () => { entries.clear(); },
  };
}

type Harness = {
  env: MinimalContext;
  app: WebappApp;
  requests: FetchRequest[];
  sockets: SocketHandle[];
  authSocket(): Promise<SocketHandle>;
  waitForReconnectSocket(): Promise<SocketHandle>;
  reconnectSocket(previous: SocketHandle, code?: number): Promise<SocketHandle>;
  sentCommands(socket: SocketHandle): Record<string, unknown>[];
  find(predicate: (el: Element) => boolean): Element | undefined;
  byId(id: string): Element | undefined;
  row(key: string): Element;
};

function createHarness(): Harness {
  const env = minimalContext();
  const context = env.context as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const doc = context.document as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  doc.documentElement = new Element("html");
  doc.visibilityState = "visible";
  doc.querySelector = (selector: string) => env.root.querySelector(selector) ?? null;
  doc.execCommand = () => false;

  const requests: FetchRequest[] = [];
  context.fetch = async (input: unknown, init: unknown): Promise<FakeResponse> => {
    const url = String(input);
    const requestInit = (init ?? {}) as { method?: string; body?: string };
    const method = requestInit.method ?? "GET";
    requests.push({ url, method, body: requestInit.body });
    if (url === "/api/session" && method === "GET") return fakeResponse(200, { ok: true, loginMethods: [] });
    if (url === "/api/projects") return fakeResponse(200, { projects: [] });
    if (url === "/api/projects/p1/catalog") {
      return fakeResponse(200, {
        entries: [{ name: "smoke", agentDefinition: { command: "/bin/smoke", displayName: "Smoke Agent" } }],
      });
    }
    if (url === "/") return fakeResponse(200, {});
    return fakeResponse(404, { error: "not found" });
  };

  const sockets: SocketHandle[] = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = FakeWebSocket.OPEN;
    sent: string[] = [];
    private readonly listeners = new Map<string, Array<(event: unknown) => void>>();
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    addEventListener(type: string, listener: (event: unknown) => void): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== listener));
    }
    send(data: unknown): void { this.sent.push(String(data)); }
    close(): void { this.readyState = FakeWebSocket.CLOSED; }
    emitMessage(data: unknown): void { this.emit("message", { data: JSON.stringify(data) }); }
    emitClose(code: number): void {
      this.readyState = FakeWebSocket.CLOSED;
      this.emit("close", { code });
    }
    private emit(type: string, event: unknown): void {
      for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
    }
  }

  const location = {
    hash: "",
    search: "",
    pathname: "/",
    protocol: "http:",
    host: "127.0.0.1:1234",
    origin: "http://127.0.0.1:1234",
    reload: () => undefined,
    replace: () => undefined,
  };
  const windowObject = {
    innerWidth: 1200,
    innerHeight: 800,
    matchMedia: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    open: () => null,
    visualViewport: undefined,
  };
  Object.assign(context, {
    Element,
    Node: Element,
    HTMLElement: Element,
    HTMLInputElement: Element,
    WebSocket: FakeWebSocket,
    location,
    history: { replaceState: () => undefined, pushState: () => undefined },
    window: windowObject,
    navigator: { clipboard: undefined, sendBeacon: () => false },
    sessionStorage: memoryStorage(),
    localStorage: memoryStorage(),
    console: { log: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    performance: { now: () => Date.now() },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    AbortSignal: { timeout: () => ({}) },
    Blob: class { constructor(readonly parts: unknown[], readonly options?: unknown) {} },
    URL,
    URLSearchParams,
  });

  const module = loadWebviewModule(env.context, resolve(__dirname, "../src/webapp/main.js")) as {
    createApp(root: Element): WebappApp;
  };
  const app = module.createApp(env.root);

  const authSocket = async (): Promise<SocketHandle> => {
    await app.start();
    await until(() => sockets.length === 1, "the initial socket");
    const socket = sockets[0]!;
    socket.emitMessage({ type: "session/status", status: "authorized" });
    await settle();
    // A welcome frame installs the base so the machine is live (and a close reconnects).
    socket.emitMessage({ t: "view", view: "welcome" });
    await settle();
    return socket;
  };

  const waitForReconnectSocket = async (): Promise<SocketHandle> => {
    const count = sockets.length;
    // The retry is armed behind the 250 ms first backoff.
    await new Promise(resolve => setTimeout(resolve, 350));
    await until(() => sockets.length === count + 1, "the reconnect socket");
    const next = sockets[sockets.length - 1]!;
    next.emitMessage({ type: "session/status", status: "authorized" });
    await settle();
    next.emitMessage({ t: "view", view: "welcome" });
    await settle();
    return next;
  };
  const reconnectSocket = async (previous: SocketHandle, code = 1006): Promise<SocketHandle> => {
    previous.emitClose(code);
    return waitForReconnectSocket();
  };

  const find = (predicate: (el: Element) => boolean): Element | undefined =>
    env.root.find(predicate) ?? env.document.body.find(predicate);
  const byId = (id: string): Element | undefined => find(el => el.id === id);
  const row = (key: string): Element => {
    const found = find(el => el.classList.contains("settings-row") && el.dataset.key === key);
    assert.ok(found, `missing settings row ${key}`);
    return found;
  };

  return {
    env,
    app,
    requests,
    sockets,
    authSocket,
    waitForReconnectSocket,
    reconnectSocket,
    sentCommands: socket => socket.sent.map(raw => JSON.parse(raw) as Record<string, unknown>),
    find,
    byId,
    row,
  };
}

function cardOf(chatId: string, title: string) {
  return {
    chatId,
    title,
    agentDisplayName: "Smoke Agent",
    agentKey: "smoke",
    directoryLabel: "p1",
    directoryFull: "/work/p1",
    primary: "ready" as const,
    unread: false,
    draft: false,
    permittedActions: ["rename" as const, "stop-and-close" as const],
  };
}

function overviewFrame(cards: ReturnType<typeof cardOf>[]) {
  return {
    t: "overview",
    snapshot: {
      overviewRev: 1,
      selection: { t: "none" },
      cards,
      counts: { open: cards.length },
      surface: "browser",
    },
  };
}

function activateViaCard(h: Harness, socket: SocketHandle, chatId: string, title: string): void {
  socket.emitMessage(overviewFrame([cardOf(chatId, title), cardOf("host-choice", "Host choice")]));
  const button = h.find(el => el.classList.contains("card-main")
    && el.parent?.parent?.dataset.chatId === chatId);
  assert.ok(button, "the overview card renders its activation control");
  button.click();
  assert.ok(
    h.sentCommands(socket).some(frame => frame.command === "overview/activate" && frame.chatId === chatId),
    "the activation was sent",
  );
}

const showChat = (chatId: string) => ({ t: "view", view: "show-chat", chatId, cwd: "/work/p1" });

describe("webapp connection-loss transient resets (compiled createApp via shared fakeDom)", () => {
  it("a refused activation releases the pending request so a host-chosen show-chat is accepted", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    activateViaCard(h, socket, "refused-chat", "Refused");

    socket.emitMessage({ t: "notice", code: "chat.previous-not-live", text: messageText("chat.previous-not-live") });
    socket.emitMessage(showChat("host-choice"));
    await settle();

    assert.equal(h.byId("chat-region-title")?.textContent, "Host choice", "the host-chosen view was presented");
  });

  it("connection loss releases the pending request so the reconnected host-chosen show-chat is accepted", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    activateViaCard(h, socket, "refused-chat", "Refused");

    const next = await h.reconnectSocket(socket);
    next.emitMessage(showChat("host-choice"));
    await settle();

    assert.equal(h.byId("chat-region-title")?.textContent, "Host choice", "the host-chosen view was presented");
  });

  it("a card opens the first chat of a project that shows none yet", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage(overviewFrame([cardOf("first", "First")]));
    await settle();
    h.env.dispatchDocument("keydown", { key: "k", code: "KeyK", ctrlKey: true });
    await settle();
    const option = h.find(el => el.classList.contains("palette-option")
      && el.dataset.kind === "conversation"
      && el.querySelector(".palette-title")?.textContent === "First");
    assert.ok(option, "the palette lists the conversation");
    option!.click();
    await settle();
    assert.ok(h.sentCommands(socket).some(frame => frame.command === "overview/activate" && frame.chatId === "first"));
  });

  it("an offline conversation activation sends nothing and records no request", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage(overviewFrame([cardOf("stale", "Stale"), cardOf("host-choice", "Host choice")]));
    await settle();
    socket.emitClose(1006);
    await settle();

    h.env.dispatchDocument("keydown", { key: "k", code: "KeyK", ctrlKey: true });
    await settle();
    const option = h.find(el => el.classList.contains("palette-option")
      && el.dataset.kind === "conversation"
      && el.querySelector(".palette-title")?.textContent === "Stale");
    assert.ok(option, "the palette lists the conversation while offline");
    option!.click();
    await settle();

    const next = await h.waitForReconnectSocket();
    next.emitMessage(showChat("host-choice"));
    await settle();
    assert.equal(h.byId("chat-region-title")?.textContent, "Host choice", "the host-chosen view was presented");
    assert.equal(
      h.sentCommands(next).some(frame => frame.command === "overview/activate"),
      false,
      "the offline activation was never sent later",
    );
  });

  it("a socket drop during launcher Start reopens the pre-start launcher without replaying the start", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage({ t: "tab/cloned", projectId: "p1", canonicalDir: "/work/p1" });
    await until(() => (h.byId("launcher-agent")?.children.length ?? 0) > 0, "the project catalog");

    h.byId("new-conversation")!.click();
    const launcher = h.find(el => el.dataset.role === "launcher");
    assert.ok(launcher !== undefined && !launcher.hidden, "the launcher opened");
    const start = h.byId("launcher-start") as Element & { disabled: boolean };
    assert.equal(start.disabled, false, "Start is enabled");
    start.click();
    assert.equal(start.disabled, true, "Start entered its in-flight state");
    const startsBefore = h.sentCommands(socket).filter(frame => frame.command === "welcome/click").length;
    assert.equal(startsBefore, 1, "the start was sent once");

    socket.emitClose(1006);
    await settle();

    assert.equal(launcher.hidden, false, "the launcher reopens after the lost start");
    const status = h.byId("launcher-status");
    assert.ok(status, "the launcher status exists");
    assert.ok(status.textContent.includes(messageText("launch.connection-lost")), "a neutral connection-lost reason is shown");
    assert.equal(start.disabled, false, "Start is usable again");
    assert.equal(
      h.sentCommands(socket).filter(frame => frame.command === "welcome/click").length,
      startsBefore,
      "the start is not re-sent automatically",
    );

    // A later unrelated notice must not replace the launcher's connection-loss reason.
    const statusBefore = status.textContent;
    socket.emitMessage({ t: "notice", code: "launch.failed", text: messageText("launch.failed", { reason: "unrelated" }) });
    await settle();
    assert.equal(status.textContent, statusBefore, "the unrelated notice did not reopen the launcher as a refusal");
  });

  it("an offline welcome/click releases its start locally and the re-presented old chat gets no first message", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage({ t: "tab/cloned", projectId: "p1", canonicalDir: "/work/p1" });
    await until(() => (h.byId("launcher-agent")?.children.length ?? 0) > 0, "the project catalog");

    h.byId("new-conversation")!.click();
    const launcher = h.find(el => el.dataset.role === "launcher");
    assert.ok(launcher !== undefined && !launcher.hidden, "the launcher opened");
    const firstMessage = h.byId("launcher-first-message") as Element & { value: string };
    firstMessage.value = "MUST-NOT-REACH-OLD-CHAT";
    // The socket is no longer open, but its close event has not updated the
    // reconnect machine yet: startLauncher posts and the bridge refuses locally.
    socket.readyState = 3;
    const before = h.sentCommands(socket).filter(frame => frame.command === "welcome/click").length;
    firstMessage.dispatch("keydown", { key: "Enter" });
    await settle();

    assert.equal(
      h.sentCommands(socket).filter(frame => frame.command === "welcome/click").length,
      before,
      "the start never reached a socket",
    );
    assert.equal(launcher.hidden, false, "the pre-start launcher reopens");
    const status = h.byId("launcher-status")!;
    assert.ok(status.textContent.includes(messageText("launch.connection-lost")), "the truthful reason is shown");
    assert.equal(status.dataset.result, "refused");
    assert.equal(firstMessage.value, "MUST-NOT-REACH-OLD-CHAT", "the typed first message stays");

    // The host re-presents the old chat once the connection is back: the
    // released start must neither consume nor send the captured message.
    socket.readyState = 1;
    socket.emitMessage(showChat("old-chat"));
    await settle();
    assert.equal(
      h.sentCommands(socket).filter(frame => frame.command === "chat/send").length,
      0,
      "the old conversation never receives the launcher's first message",
    );
  });

  it("a socket drop during a settings save clears the pending status and in-flight key so saving works again", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage({
      t: "settings/management",
      revision: "rev-1",
      settings: {
        autoApprovePermissions: { value: "ask", scope: "default", entryRevision: null, layers: {} },
        busySendMode: { value: "queue", scope: "default", entryRevision: null, layers: {} },
        inactivityWarningSeconds: { value: 300, scope: "default", entryRevision: null, layers: {} },
        logLevel: { value: "info", scope: "default", entryRevision: null, layers: {} },
      },
    });
    await settle();

    // The top bar's More menu holds Settings (same toggle as the old header button).
    const chooseSettings = (): void => {
      const more = h.byId("header-more")!;
      more.focus();
      more.click();
      const label = h.find(el => el.classList.contains("action-menu-label") && el.textContent === "Settings");
      const item = label?.parent ?? undefined;
      assert.ok(item !== undefined && item.classList.contains("header-more-item"), "the More menu lists Settings");
      item.click();
    };
    chooseSettings();
    const input = h.row("inactivityWarningSeconds").find(el => el.dataset.role === "settings-value") as Element & { value: string };
    assert.ok(input, "the inactivity value input rendered");
    input.value = "777";
    input.dispatch("input");
    input.dispatch("keydown", { key: "Enter" });
    assert.equal(h.sentCommands(socket).filter(frame => frame.command === "settings/save").length, 1, "the save was sent");
    assert.equal(h.byId("settings-status")?.dataset.result, "pending");

    socket.emitClose(1006);
    await settle();

    const status = h.byId("settings-status")!;
    assert.equal(textOf(status), "", "the pending status is cleared");
    assert.notEqual(status.dataset.result, "pending", "no pending status remains");

    const next = await h.waitForReconnectSocket();
    chooseSettings();
    const reopened = h.row("inactivityWarningSeconds").find(el => el.dataset.role === "settings-value") as Element & { value: string };
    assert.equal(reopened.value, "", "the server fact replaces the lost edit");
    reopened.value = "777";
    reopened.dispatch("input");
    reopened.dispatch("keydown", { key: "Enter" });
    assert.equal(
      h.sentCommands(next).filter(frame => frame.command === "settings/save").length,
      1,
      "the same key can be saved again",
    );
  });

  it("a settings change while reconnecting is refused and reverted, and the same key saves once live", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage({
      t: "settings/management",
      revision: "rev-1",
      settings: {
        autoApprovePermissions: { value: "ask", scope: "default", entryRevision: null, layers: {} },
        busySendMode: { value: "queue", scope: "default", entryRevision: null, layers: {} },
        inactivityWarningSeconds: { value: 300, scope: "default", entryRevision: null, layers: {} },
        logLevel: { value: "info", scope: "default", entryRevision: null, layers: {} },
      },
    });
    await settle();

    const chooseSettings = (): void => {
      const more = h.byId("header-more")!;
      more.focus();
      more.click();
      const label = h.find(el => el.classList.contains("action-menu-label") && el.textContent === "Settings");
      const item = label?.parent ?? undefined;
      assert.ok(item !== undefined && item.classList.contains("header-more-item"), "the More menu lists Settings");
      item.click();
    };
    chooseSettings();
    socket.emitClose(1006);
    await settle();
    assert.equal(h.byId("settings-panel")?.hidden, true, "connection loss closes the drawer");

    // Reopen while the connection is reconnecting: the cached rows render.
    chooseSettings();
    assert.equal(h.byId("settings-panel")?.hidden, false, "the drawer reopens while reconnecting");
    const select = h.row("autoApprovePermissions").find(el => el.dataset.role === "settings-value") as Element & { value: string };
    assert.equal(select.value, "");
    select.value = "allowAll";
    select.dispatch("change");
    await settle();
    assert.equal(select.value, "", "the refused change reverts the control");
    const status = h.byId("settings-status")!;
    assert.equal(status.dataset.result, "refused");
    assert.match(textOf(status), /reconnecting/i);
    assert.equal(socket.sent.some(raw => (JSON.parse(raw) as { command?: string }).command?.startsWith("settings/save")), false);

    const next = await h.waitForReconnectSocket();
    h.row("autoApprovePermissions").find(el => el.dataset.role === "settings-value")!.value = "allowAll";
    (h.row("autoApprovePermissions").find(el => el.dataset.role === "settings-value") as Element).dispatch("change");
    await settle();
    const saves = h.sentCommands(next).filter(frame => frame.command === "settings/save");
    assert.equal(saves.length, 1, "the same key saves once the connection is live");
    assert.equal(saves[0]!.key, "autoApprovePermissions");
    assert.equal(saves[0]!.value, "allowAll");
    assert.equal(h.byId("settings-status")?.dataset.result, "pending");
  });

  it("an open prompt search says the connection is gone and asks again once it is live", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage(showChat("c1"));
    await settle();
    const chatMount = h.find(el => el.dataset.role === "chat-mount");
    assert.ok(chatMount, "the chat mount is present");
    chatMount!.dispatch("keydown", { altKey: true, code: "KeyR", key: "r" });
    await settle();
    assert.ok(h.find(el => el.dataset.role === "prompt-search"), "the prompt search panel opened");
    const note = (): string => textOf(h.find(el => el.dataset.role === "prompt-search-note")!);
    assert.equal(note(), "Loading…");
    assert.equal(h.sentCommands(socket).filter(frame => frame.command === "chat/prompts").length, 1);

    socket.emitClose(1006);
    await settle();
    assert.equal(h.env.root.dataset.connection, "reconnecting");
    assert.equal(note(), "Not connected to the server.");

    await new Promise(resolve => setTimeout(resolve, 350));
    await until(() => h.sockets.length === 2, "the reconnect socket");
    const next = h.sockets[1]!;
    next.emitMessage({ type: "session/status", status: "authorized" });
    await settle();
    next.emitMessage({ t: "snapshot", chatId: "c1", rev: 1, items: [] });
    await settle();
    assert.equal(h.env.root.dataset.connection, "live");
    assert.equal(note(), "Loading…");
    assert.equal(h.sentCommands(next).filter(frame => frame.command === "chat/prompts").length, 1);
  });

  it("ending a chat drops its page-side tool records and changed-file marks", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    socket.emitMessage({ t: "tab/cloned", projectId: "p1", canonicalDir: "/work/p1" });
    await settle();
    socket.emitMessage(showChat("chat-a"));
    socket.emitMessage({
      t: "snapshot", chatId: "chat-a", rev: 1,
      items: [{ type: "tool", id: "i1", toolCallId: "call-1", kind: "edit", diffs: [{ path: "x.ts" }] }],
    });
    socket.emitMessage({
      t: "files/listing", projectId: "p1", path: "",
      entries: [{ name: "x.ts", kind: "file", symlink: false }],
    });
    await settle();
    const mark = () => h.find(el => el.title === "Changed in this conversation");
    assert.ok(mark(), "the edit marks x.ts as changed in this conversation");

    socket.emitMessage({ t: "stop/ended", chatId: "chat-a" });
    await settle();
    assert.equal(mark(), undefined, "the ended chat's records and changed marks are dropped");
  });

  it("an open diagnostics drawer re-reads diagnostics and traffic once the connection is live again", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    const reads = (handle: SocketHandle): string[] =>
      h.sentCommands(handle)
        .map((frame) => frame.command)
        .filter((command): command is string => command === "diagnostics/read" || command === "traffic/read");
    socket.emitClose(1006);
    await settle();
    const toggle = h.byId("strip-diagnostics");
    assert.ok(toggle, "the diagnostics toggle exists");
    toggle!.click();
    await settle();
    assert.deepEqual(reads(socket), [], "no read while the connection is not ready");

    const next = await h.waitForReconnectSocket();
    assert.deepEqual(reads(next), ["diagnostics/read", "traffic/read"], "the ready connection re-reads them");
    assert.equal(
      h.sentCommands(next).some((frame) => frame.command === "report/read"),
      false,
      "the configuration report stays an explicit action",
    );
  });

  it("a closed diagnostics drawer sends nothing when the connection is live again", async () => {
    const h = createHarness();
    const socket = await h.authSocket();
    const next = await h.reconnectSocket(socket);
    assert.equal(
      h.sentCommands(next).some((frame) => frame.command === "diagnostics/read" || frame.command === "traffic/read"),
      false,
    );
  });
});
