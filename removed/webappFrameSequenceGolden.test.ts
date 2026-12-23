// The app-level frame-sequence golden: drives the compiled `createApp` over the
// shared fake DOM with a fake fetch/WebSocket transport through the recorded
// reconnect/probe/auth sequence and records DOM state and sent frames after each
// step. Re-record with UPDATE_WEBAPP_FRAME_GOLDEN=1.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolve } from "node:path";
import { Element, loadWebviewModule, minimalContext, type MinimalContext } from "./support/fakeDom.js";
import { barEntries, barLine } from "./support/messageBarDom.js";
import { settle, until } from "./support/ticks.js";

const GOLDEN = path.resolve(process.cwd(), "test", "fixtures", "webappFrameSequenceGolden.json");

type State = "connecting" | "authorized" | "unauthorized" | "disconnected";
type WebappApp = { start(): Promise<void>; show(state: State): void };

type SessionAnswer = { status: number; body: unknown };
type FakeResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
};

type FetchRequest = { url: string; method: string };

type SocketHandle = {
  index: number;
  readyState: number;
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

function cardOf(chatId: string, title: string, extra: Record<string, unknown> = {}) {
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
    ...extra,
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

type Harness = {
  env: MinimalContext;
  app: WebappApp;
  requests: FetchRequest[];
  sockets: SocketHandle[];
  sent: Array<{ socket: number; frame: unknown }>;
  sessionQueue: SessionAnswer[];
  passwordQueue: SessionAnswer[];
  record(from: { sent: number; requests: number }): { dom: unknown; sent: unknown[]; requests: FetchRequest[] };
  mark(): { sent: number; requests: number };
  find(predicate: (el: Element) => boolean): Element | undefined;
  byId(id: string): Element | undefined;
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
  const sessionQueue: SessionAnswer[] = [];
  const passwordQueue: SessionAnswer[] = [];
  context.fetch = async (input: unknown, init: unknown): Promise<FakeResponse> => {
    const url = String(input);
    const requestInit = (init ?? {}) as { method?: string };
    const method = requestInit.method ?? "GET";
    requests.push({ url, method });
    if (url === "/api/session" && method === "GET") {
      const answer = sessionQueue.shift() ?? { status: 500, body: {} };
      return fakeResponse(answer.status, answer.body);
    }
    if (url === "/api/session" && method === "POST") return fakeResponse(200, { ok: true });
    if (url === "/api/session/password" && method === "POST") {
      const answer = passwordQueue.shift() ?? { status: 500, body: {} };
      return fakeResponse(answer.status, answer.body);
    }
    if (url === "/api/projects" && method === "GET") return fakeResponse(200, { projects: [] });
    if (url === "/api/projects/p1/catalog" && method === "GET") return fakeResponse(200, { entries: [] });
    if (url === "/api/projects/p1/configuration" && method === "GET") {
      return fakeResponse(200, { entries: [], diagnostics: [] });
    }
    if (url === "/") return fakeResponse(200, {});
    return fakeResponse(404, { error: "not found" });
  };

  const sockets: SocketHandle[] = [];
  const sent: Array<{ socket: number; frame: unknown }> = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = FakeWebSocket.OPEN;
    private readonly listeners = new Map<string, Array<(event: unknown) => void>>();
    readonly url: string;
    readonly index: number;
    constructor(url: string) {
      this.url = url;
      this.index = sockets.length;
      sockets.push(this);
    }
    addEventListener(type: string, listener: (event: unknown) => void): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== listener));
    }
    send(data: unknown): void {
      sent.push({ socket: this.index, frame: JSON.parse(String(data)) as unknown });
    }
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

  const find = (predicate: (el: Element) => boolean): Element | undefined =>
    env.root.find(predicate) ?? env.document.body.find(predicate);
  const byId = (id: string): Element | undefined => find(el => el.id === id);

  const mark = () => ({ sent: sent.length, requests: requests.length });
  const record = (from: { sent: number; requests: number }) => ({
    dom: buildDomSnapshot({ env, find, byId }),
    sent: sent.slice(from.sent),
    requests: requests.slice(from.requests),
  });

  return { env, app, requests, sockets, sent, sessionQueue, passwordQueue, record, mark, find, byId };
}

async function recordSequence(): Promise<Record<string, unknown>> {
  const h = createHarness();
  const steps: Array<[string, () => Promise<void> | void]> = [];
  const add = (name: string, run: () => Promise<void> | void): void => { steps.push([name, run]); };

  add("start (GET /api/session 200, socket opens)", async () => {
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    await settle();
  });
  add("session/status authorized", async () => {
    h.sockets[0]!.emitMessage({ type: "session/status", status: "authorized", tabId: "tab-1" });
    await settle();
  });
  add("tab/cloned selects the project", async () => {
    h.sockets[0]!.emitMessage({ t: "tab/cloned", projectId: "p1", canonicalDir: "/work/p1" });
    await settle();
    await settle();
  });
  add("view welcome", async () => {
    h.sockets[0]!.emitMessage({ t: "view", view: "welcome", catalog: [] });
    await settle();
  });
  add("view show-chat", async () => {
    h.sockets[0]!.emitMessage({ t: "view", view: "show-chat", chatId: "c1", cwd: "/work/p1", bannerTitle: "Conversation 1" });
    await settle();
  });
  add("chat updates (snapshot, session-meta, queued-prompts)", async () => {
    h.sockets[0]!.emitMessage({ t: "snapshot", chatId: "c1", rev: 1, items: [] });
    h.sockets[0]!.emitMessage({ t: "session-meta", chatId: "c1", bannerTitle: "Conversation 1", usage: null });
    h.sockets[0]!.emitMessage({
      t: "queued-prompts", chatId: "c1", count: 1,
      items: [{ id: "q1", preview: "hello", truncated: false, attachments: 0 }],
      lastDelta: "enqueued", live: true,
    });
    await settle();
  });
  add("overview snapshot with a pending request", async () => {
    h.sockets[0]!.emitMessage(overviewFrame([
      cardOf("c1", "Conversation 1"),
      cardOf("c2", "Conversation 2", { primary: "needs-input", pendingRequests: ["permission"] }),
    ]));
    await settle();
  });
  add("strip-focus (Open, then show-chat answer)", async () => {
    const open = h.find(el => el.classList.contains("pending-request-open") && el.dataset.chatId === "c2");
    assert.ok(open, "the pending-request strip renders the other root's Open control");
    open.click();
    await settle();
    h.sockets[0]!.emitMessage({ t: "view", view: "show-chat", chatId: "c2", cwd: "/work/p1", bannerTitle: "Conversation 2" });
    await settle();
  });
  add("auth frame on the presented chat", async () => {
    h.sockets[0]!.emitMessage({
      t: "auth", chatId: "c2", state: "waiting-pick",
      methods: [{ id: "m1", name: "Sign in", type: "agent" }],
    });
    await settle();
  });
  add("disconnect (1006), session probe 200, reconnect socket", async () => {
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    h.sockets[0]!.emitClose(1006);
    await settle();
    await new Promise(resolveWait => setTimeout(resolveWait, 350));
    await until(() => h.sockets.length === 2, "the reconnect socket");
    await settle();
  });
  add("reconnected session/status authorized and welcome", async () => {
    h.sockets[1]!.emitMessage({ type: "session/status", status: "authorized", tabId: "tab-1" });
    await settle();
    h.sockets[1]!.emitMessage({ t: "view", view: "welcome", catalog: [] });
    await settle();
  });
  add("auth-required answer (1006 close, probe 401 with password login)", async () => {
    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: ["password"] } });
    h.sockets[1]!.emitClose(1006);
    await until(() => h.env.root.dataset.state === "unauthorized", "the probe-driven unauthorized state");
    await settle();
  });
  add("password sign-in opens a fresh socket", async () => {
    const login = h.find(el => el.dataset.role === "login");
    assert.ok(login, "the login surface mounted");
    const username = login.querySelector("[data-role='login-username']") as (Element & { value: string }) | undefined;
    const password = login.querySelector("[data-role='login-password']") as (Element & { value: string }) | undefined;
    const form = login.querySelector("[data-role='login-form']");
    assert.ok(username && password && form, "the login form renders");
    username.value = "alice";
    password.value = "correct-horse-battery-staple";
    h.passwordQueue.push({ status: 200, body: { ok: true } });
    form.dispatch("submit");
    await until(() => h.sockets.length === 3, "the post-sign-in socket");
    await settle();
  });
  add("close 1008", async () => {
    h.sockets[2]!.emitMessage({ type: "session/status", status: "authorized", tabId: "tab-1" });
    await settle();
    h.sockets[2]!.emitClose(1008);
    await settle();
  });

  const out: Record<string, unknown> = {};
  for (const [name, run] of steps) {
    const from = h.mark();
    await run();
    out[name] = h.record(from);
  }
  return out;
}

type DomTree = [string, string, string, string, Record<string, string>, Record<string, string>, DomTree[]];

function domTree(el: Element): DomTree {
  return [el.tag, el.id, el.className, el.textContent, { ...el.dataset }, { ...el.attrs }, el.children.map(domTree)];
}

function buildDomSnapshot(h: Pick<Harness, "env" | "find" | "byId">): unknown {
  const active = h.env.document.activeElement;
  const byRole = (role: string): Element | undefined => h.find(el => el.dataset.role === role);
  const mount = byRole("chat-mount");
  const pending = h.byId("pending-requests");
  return {
    app: { ...h.env.root.dataset },
    display: h.byId("chat-region")?.dataset.display ?? null,
    title: h.byId("chat-region-title")?.textContent ?? null,
    surfaces: {
      chatMountHidden: mount?.hidden ?? null,
      chatEmptyHidden: byRole("chat-empty")?.hidden ?? null,
      launcherHidden: byRole("launcher")?.hidden ?? null,
      loginHidden: byRole("login")?.hidden ?? null,
      pendingRequestsHidden: pending?.hidden ?? null,
    },
    barLine: barLine(h.env.root) ?? null,
    barEntries: barEntries(h.env.root),
    activeElement: active === null ? null : {
      tag: active.tag,
      id: active.id,
      className: active.className,
      role: active.dataset.role ?? null,
      chatId: active.dataset.chatId ?? null,
    },
    chatMount: mount === undefined ? null : domTree(mount),
    pendingRequests: pending === undefined ? null : domTree(pending),
    root: domTree(h.env.root),
  };
}

describe("webapp frame-sequence golden", () => {
  it("DOM state and sent frames after every recorded step match the golden", async function () {
    this.timeout(20_000);
    const actual = JSON.parse(JSON.stringify(await recordSequence())) as unknown;
    if (process.env.UPDATE_WEBAPP_FRAME_GOLDEN === "1" || !existsSync(GOLDEN)) {
      writeFileSync(GOLDEN, `${JSON.stringify(actual)}\n`);
    }
    assert.deepEqual(actual, JSON.parse(readFileSync(GOLDEN, "utf8")));
  });
});
