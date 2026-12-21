// App-level password sign-in flow on the shared fake DOM: the real compiled
// `createApp` with a fake fetch/WebSocket transport. Verifies the unauthorized
// surface choice (empty vs login) from `GET /api/session`'s `loginMethods`, the
// post-sign-in authorized boot, the reconnect probe's 401 refresh and the
// WebSocket 1008 path using the cached capability.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Element, loadWebviewModule, minimalContext, type MinimalContext } from "./support/fakeDom.js";
import { barEntries, barLine } from "./support/messageBarDom.js";
import { settle, until } from "./support/ticks.js";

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

type FetchRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
};

type SocketHandle = {
  url: string;
  readyState: number;
  sent: string[];
  closeCalls: number;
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
  sessionQueue: SessionAnswer[];
  passwordQueue: SessionAnswer[];
  logs: string[];
  loginRegion(): Element;
  loginForm(): Element;
  username(): Element;
  password(): Element;
  error(): Element;
  chatEmpty(): Element;
  chatMount(): Element;
  launcher(): Element;
  submit(): void;
  authorizeSocket(socket: SocketHandle): Promise<void>;
  state(): string | undefined;
};

function createHarness(): Harness {
  const env = minimalContext();
  const context = env.context as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const doc = context.document as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  doc.documentElement = new Element("html");
  doc.visibilityState = "visible";
  doc.querySelector = (selector: string) => env.root.querySelector(selector) ?? null;
  doc.execCommand = () => false;

  const logs: string[] = [];
  const spy = (...args: unknown[]): void => {
    logs.push(args.map(value => {
      try { return typeof value === "string" ? value : JSON.stringify(value); } catch { return String(value); }
    }).join(" "));
  };

  const requests: FetchRequest[] = [];
  const sessionQueue: SessionAnswer[] = [];
  const passwordQueue: SessionAnswer[] = [];
  context.fetch = async (input: unknown, init: unknown): Promise<FakeResponse> => {
    const url = String(input);
    const requestInit = (init ?? {}) as { method?: string; headers?: Record<string, string>; body?: string };
    const method = requestInit.method ?? "GET";
    requests.push({ url, method, headers: requestInit.headers ?? {}, body: requestInit.body });
    if (url === "/api/session" && method === "GET") {
      const answer = sessionQueue.shift() ?? { status: 500, body: {} };
      return fakeResponse(answer.status, answer.body);
    }
    if (url === "/api/session/password" && method === "POST") {
      const answer = passwordQueue.shift() ?? { status: 500, body: {} };
      return fakeResponse(answer.status, answer.body);
    }
    if (url === "/api/projects") return fakeResponse(200, { projects: [] });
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
    closeCalls = 0;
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
    close(): void { this.closeCalls += 1; this.readyState = FakeWebSocket.CLOSED; }
    emitMessage(data: unknown): void {
      this.emit("message", { data: JSON.stringify(data) });
    }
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
    console: { log: spy, info: spy, warn: spy, error: spy, debug: spy },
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

  const findRole = (role: string): Element => {
    const found = env.root.find(node => node.dataset.role === role);
    assert.ok(found, `missing [data-role="${role}"]`);
    return found;
  };
  const loginRegion = () => findRole("login");
  const loginForm = () => {
    const form = loginRegion().querySelector("[data-role='login-form']");
    assert.ok(form, "the login form is mounted");
    return form;
  };
  const field = (role: string) => {
    const found = loginRegion().querySelector(`[data-role='${role}']`);
    assert.ok(found, `missing [data-role='${role}'] in the login surface`);
    return found;
  };

  return {
    env,
    app,
    requests,
    sockets,
    sessionQueue,
    passwordQueue,
    logs,
    loginRegion,
    loginForm,
    username: () => field("login-username"),
    password: () => field("login-password"),
    error: () => field("login-error"),
    chatEmpty: () => findRole("chat-empty"),
    chatMount: () => findRole("chat-mount"),
    launcher: () => findRole("launcher"),
    submit: () => {
      const prevented = loginForm().dispatch("submit");
      assert.equal(prevented, true, "the submit listener prevents navigation");
    },
    authorizeSocket: async (socket: SocketHandle) => {
      socket.emitMessage({ type: "session/status", status: "authorized" });
      await settle();
    },
    state: () => env.root.dataset.state,
  };
}

const saysNotAuthorized = (env: MinimalContext): boolean =>
  barLine(env.root)?.text === "Not authorized" || barEntries(env.root).some(entry => entry.includes("Not authorized"));

describe("webapp password sign-in app flow (compiled createApp via shared fakeDom)", () => {
  for (const { label, body } of [
    { label: "missing loginMethods", body: { error: "unauthorized" } },
    { label: "empty loginMethods", body: { error: "unauthorized", loginMethods: [] } },
  ]) {
    it(`401 without password login keeps today's empty surface and not-authorized line (${label})`, async () => {
      const h = createHarness();
      h.sessionQueue.push({ status: 401, body });
      await h.app.start();
      assert.equal(h.state(), "unauthorized");
      assert.equal(h.loginRegion().hidden, true, "no login surface is visible");
      assert.equal(h.chatEmpty().hidden, false, "the empty surface is shown");
      assert.equal(h.launcher().hidden, true);
      assert.equal(saysNotAuthorized(h.env), true, "the message bar carries Not authorized");
      assert.ok(h.sockets.length === 0, "no socket is opened on an unauthorized boot");
    });
  }

  it("401 carrying password login shows the login surface, keeps data-state unauthorized, suppresses the line and focuses the username", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: ["password"] } });
    await h.app.start();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, false, "the login surface is visible");
    assert.equal(h.chatEmpty().hidden, true, "the empty surface is replaced");
    assert.equal(h.launcher().hidden, true);
    assert.equal(saysNotAuthorized(h.env), false, "the redundant not-authorized line is suppressed");
    assert.equal(barLine(h.env.root), undefined, "the bar line stays quiet");
    assert.equal(h.env.document.activeElement, h.username(), "the username field has focus");
    assert.equal((h.username() as Element & { value: string }).value, "");
  });

  it("successful password sign-in re-enters the authorized boot exactly once and shows the form again after a 1008 close", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: ["password"] } });
    await h.app.start();
    (h.username() as Element & { value: string }).value = "alice";
    (h.password() as Element & { value: string }).value = "correct-horse-battery-staple";
    h.passwordQueue.push({ status: 200, body: { ok: true } });
    h.submit();
    await until(() => h.sockets.length === 1, "the post-sign-in socket");
    const post = h.requests.find(request => request.url === "/api/session/password");
    assert.ok(post, "the credential POST was sent");
    assert.equal(post.method, "POST");
    assert.equal(post.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(post.body ?? ""), { username: "alice", password: "correct-horse-battery-staple" });
    assert.equal((h.password() as Element & { value: string }).value, "", "the password is cleared after success");
    assert.equal(h.loginForm().hasAttribute("data-busy"), false);
    assert.equal(h.sockets.length, 1, "exactly one socket opens after sign-in");

    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    assert.equal(h.state(), "authorized");
    assert.equal(h.loginRegion().hidden, true, "the authorized surface replaces the form");
    assert.equal(h.chatEmpty().hidden, false);
    await settle();

    // A 1008 close (global logout from another device) uses the cached password capability.
    socket.emitClose(1008);
    await settle();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, false, "the form returns on a policy close");
    assert.equal(saysNotAuthorized(h.env), false);
    assert.equal(h.env.document.activeElement, h.username());
    assert.equal(h.requests.filter(request => request.url === "/api/session" && request.method === "GET").length, 1, "no probe round trip on a 1008 close");
    assert.equal(socket.closeCalls, 0, "the app never hit a caught error path");
  });

  it("re-signing in in the same tab shows an already mounted chat surface again without a reload", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitMessage({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    await settle();
    assert.equal(h.chatMount().hidden, false, "the chat surface owns the body");

    // A logout from another client closes this tab's socket with 1008.
    socket.emitClose(1008);
    await settle();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, false);
    assert.equal(h.chatMount().hidden, true, "the login surface replaces the chat");

    (h.username() as Element & { value: string }).value = "alice";
    (h.password() as Element & { value: string }).value = "correct-horse-battery-staple";
    h.passwordQueue.push({ status: 200, body: { ok: true } });
    h.submit();
    await until(() => h.sockets.length === 2, "the post-re-sign-in socket");
    await h.authorizeSocket(h.sockets[1]!);
    assert.equal(h.state(), "authorized");
    assert.equal(h.chatMount().hidden, false, "the mounted chat returns without a reload");
    assert.equal(h.loginRegion().hidden, true);
  });

  it("reconnect-probe 401 refreshes loginMethods from its body and surfaces the form when password login is advertised", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: [] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitMessage({ t: "view", view: "welcome" });
    assert.equal(h.state(), "authorized");

    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: ["password"] } });
    socket.emitClose(1006);
    await until(() => h.state() === "unauthorized", "the probe-driven unauthorized state");
    assert.equal(h.requests.filter(request => request.url === "/api/session" && request.method === "GET").length, 2, "the probe fetched the session");
    assert.equal(h.loginRegion().hidden, false, "the 401 body's loginMethods enables the form");
    assert.equal(h.chatEmpty().hidden, true);
    assert.equal(saysNotAuthorized(h.env), false);
    assert.equal(h.env.document.activeElement, h.username());
  });

  it("reconnect-probe 401 without password clears a cached capability and shows the empty surface with the line", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitMessage({ t: "view", view: "welcome" });

    h.sessionQueue.push({ status: 401, body: { error: "unauthorized", loginMethods: [] } });
    socket.emitClose(1006);
    await until(() => h.state() === "unauthorized", "the probe-driven unauthorized state");
    assert.equal(h.loginRegion().hidden, true, "the refreshed empty loginMethods hides the form");
    assert.equal(h.chatEmpty().hidden, false);
    assert.equal(saysNotAuthorized(h.env), true);
  });

  it("a 1008 close with password login off shows today's empty surface and not-authorized line", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: [] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    socket.emitClose(1008);
    await settle();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, true);
    assert.equal(h.chatEmpty().hidden, false);
    assert.equal(saysNotAuthorized(h.env), true);
  });

  it("an authorized start with password login available surfaces the form on a 1008 close from the cached capability", async () => {
    const h = createHarness();
    h.sessionQueue.push({ status: 200, body: { ok: true, loginMethods: ["password"] } });
    await h.app.start();
    await until(() => h.sockets.length === 1, "the initial socket");
    const socket = h.sockets[0]!;
    await h.authorizeSocket(socket);
    assert.equal(h.state(), "authorized");
    assert.equal(h.loginRegion().hidden, true, "the form is hidden while authorized");

    socket.emitClose(1008);
    await settle();
    assert.equal(h.state(), "unauthorized");
    assert.equal(h.loginRegion().hidden, false, "the cached capability surfaces the form");
    assert.equal(h.chatEmpty().hidden, true);
    assert.equal(saysNotAuthorized(h.env), false);
    assert.equal(h.env.document.activeElement, h.username());
  });
});
