// Compiled web app harness: one fake browser (fetch routing, WebSocket class,
// location/history, storage, console) over the shared fake DOM. No private
// document stubs, no `any` casts.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { backoffDelay } from "../../src/client/reconnect.js";
import { Element, loadWebviewModule, minimalContext, type MinimalContext } from "./fakeDom.js";
import { delay, settle, until } from "./ticks.js";
import { createManualTimers, type ManualTimers } from "./manualTimers.js";

export type FakeResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
};

export type FetchRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
};

export type SocketHandle = {
  url: string;
  readyState: number;
  sent: string[];
  closeCalls: number;
  emitMessage(data: unknown): void;
  emitClose(code: number): void;
};

export type WebappApp = { start(): Promise<void> };

export type WebappHarnessOptions = {
  /** Answers one request; undefined falls through to the 404 default. */
  route?: (request: FetchRequest) => FakeResponse | undefined | Promise<FakeResponse | undefined>;
  /** Inject deterministic browser timers (default true); `false` uses real ones. */
  manualTimers?: boolean;
};

/** The repeated `settings/management` frame with all four defaults. */
export function settingsFrame(overrides: {
  revision?: string;
  autoApprovePermissions?: string;
  busySendMode?: string;
  inactivityWarningSeconds?: number;
  logLevel?: string;
} = {}) {
  const entry = <T>(value: T) => ({ value, scope: "default", entryRevision: null, layers: {} });
  return {
    t: "settings/management",
    revision: overrides.revision ?? "rev-1",
    settings: {
      autoApprovePermissions: entry(overrides.autoApprovePermissions ?? "ask"),
      busySendMode: entry(overrides.busySendMode ?? "queue"),
      inactivityWarningSeconds: entry(overrides.inactivityWarningSeconds ?? 300),
      logLevel: entry(overrides.logLevel ?? "info"),
    },
  };
}

export function fakeResponse(status: number, body: unknown): FakeResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  };
}

export function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
    clear: () => { entries.clear(); },
  };
}

export type WebappHarness = {
  env: MinimalContext;
  app: WebappApp;
  requests: FetchRequest[];
  sockets: SocketHandle[];
  logs: string[];
  sentCommands(socket: SocketHandle): Record<string, unknown>[];
  find(predicate: (el: Element) => boolean): Element | undefined;
  byId(id: string): Element | undefined;
  authSocket(): Promise<SocketHandle>;
  waitForReconnectSocket(): Promise<SocketHandle>;
  reconnectSocket(previous: SocketHandle, code?: number): Promise<SocketHandle>;
  /** Close `previous`, advance/await the reconnect, authorize it and optionally
   *  emit a view or snapshot frame before resolving. */
  reconnectTo(previous: SocketHandle, options?: { code?: number; attempt?: number; view?: unknown; snapshot?: unknown }): Promise<SocketHandle>;
  /** Open the Settings drawer through the More menu. */
  openSettings(): void;
  /** The manual timers when injected (`manualTimers !== false`). */
  timers: ManualTimers | undefined;
  advanceTimers(ms: number): void;
};

export function createWebappHarness(options: WebappHarnessOptions = {}): WebappHarness {
  const env = minimalContext();
  const context = env.context;
  const timers = options.manualTimers === false ? undefined : createManualTimers();
  const logs: string[] = [];
  const record = (...args: unknown[]): void => {
    logs.push(args.map((value) => {
      try { return typeof value === "string" ? value : JSON.stringify(value); } catch { return String(value); }
    }).join(" "));
  };

  const requests: FetchRequest[] = [];
  context.fetch = async (input: unknown, init: unknown): Promise<FakeResponse> => {
    const url = String(input);
    const requestInit = (init ?? {}) as { method?: string; headers?: Record<string, string>; body?: string };
    const method = requestInit.method ?? "GET";
    const request: FetchRequest = { url, method, headers: requestInit.headers ?? {}, body: requestInit.body };
    requests.push(request);
    const routed = await options.route?.(request);
    return routed ?? fakeResponse(404, { error: "not found" });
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
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
    }
    send(data: unknown): void { this.sent.push(String(data)); }
    close(): void { this.closeCalls += 1; this.readyState = FakeWebSocket.CLOSED; }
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
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    open: () => null,
    visualViewport: undefined,
  };

  context.WebSocket = FakeWebSocket;
  context.location = location;
  context.history = { replaceState: () => undefined, pushState: () => undefined };
  context.window = windowObject;
  context.navigator = { clipboard: undefined, sendBeacon: () => false };
  context.sessionStorage = memoryStorage();
  context.localStorage = memoryStorage();
  context.console = { log: record, info: record, warn: record, error: record, debug: record };
  if (timers !== undefined) {
    context.setTimeout = timers.setTimeout;
    context.clearTimeout = timers.clearTimeout;
    context.setInterval = timers.setInterval;
    context.clearInterval = timers.clearInterval;
    context.performance = { now: () => timers.now() };
  } else {
    context.setTimeout = setTimeout;
    context.clearTimeout = clearTimeout;
    context.setInterval = setInterval;
    context.clearInterval = clearInterval;
    context.performance = { now: () => Date.now() };
  }
  context.queueMicrotask = queueMicrotask;
  context.requestAnimationFrame = () => 0;
  context.cancelAnimationFrame = () => undefined;
  context.AbortSignal = { timeout: () => ({}) };
  context.Blob = class { constructor(readonly parts: unknown[], readonly options?: unknown) {} };
  context.URL = URL;
  context.URLSearchParams = URLSearchParams;

  const module = loadWebviewModule(env.context, resolve(__dirname, "../../src/webapp/main.js")) as {
    createApp(root: Element): WebappApp;
  };
  const app = module.createApp(env.root);

  const authSocket = async (): Promise<SocketHandle> => {
    await app.start();
    await until(() => sockets.length === 1, "the initial socket");
    const socket = sockets[0]!;
    socket.emitMessage({ type: "session/status", status: "authorized" });
    await settle();
    socket.emitMessage({ t: "view", view: "welcome" });
    await settle();
    return socket;
  };

  /** Wait for the reconnect socket after a close, advancing manual timers. */
  const nextReconnectSocket = async (attempt: number): Promise<SocketHandle> => {
    const count = sockets.length;
    const wait = backoffDelay(attempt);
    if (timers !== undefined) {
      // The close's auth probe settles in a microtask and may release the
      // armed retry only after the first timer turn: drain it, then advance.
      for (let turn = 0; turn < 4 && sockets.length === count; turn += 1) {
        await settle();
        timers.advance(wait);
        await settle();
      }
    } else {
      await delay(wait + 100);
    }
    await until(() => sockets.length === count + 1, "the reconnect socket");
    return sockets[sockets.length - 1]!;
  };

  const waitForReconnectSocket = async (): Promise<SocketHandle> => {
    const next = await nextReconnectSocket(0);
    next.emitMessage({ type: "session/status", status: "authorized" });
    await settle();
    next.emitMessage({ t: "view", view: "welcome" });
    await settle();
    return next;
  };

  const find = (predicate: (el: Element) => boolean): Element | undefined =>
    env.root.find(predicate) ?? env.document.body.find(predicate);

  const openSettings = (): void => {
    const more = find(el => el.id === "header-more");
    assert.ok(more, "the header More button exists");
    more.focus();
    more.click();
    const label = find(el => el.classList.contains("action-menu-label") && el.textContent === "Settings");
    const item = label?.parent ?? undefined;
    assert.ok(item !== undefined && item.classList.contains("header-more-item"), "the More menu lists Settings");
    item.click();
  };

  return {
    env,
    app,
    requests,
    sockets,
    logs,
    sentCommands: (socket) => socket.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>),
    find,
    byId: (id) => find((el) => el.id === id),
    authSocket,
    waitForReconnectSocket,
    reconnectSocket: async (previous, code = 1006) => {
      previous.emitClose(code);
      return waitForReconnectSocket();
    },
    reconnectTo: async (previous, connectOptions = {}) => {
      previous.emitClose(connectOptions.code ?? 1006);
      const next = await nextReconnectSocket(connectOptions.attempt ?? 0);
      next.emitMessage({ type: "session/status", status: "authorized" });
      await settle();
      if (connectOptions.view !== undefined) {
        next.emitMessage(connectOptions.view);
        await settle();
      }
      if (connectOptions.snapshot !== undefined) {
        next.emitMessage(connectOptions.snapshot);
        await settle();
      }
      return next;
    },
    openSettings,
    timers,
    advanceTimers: (ms: number) => {
      if (timers === undefined) throw new Error("advanceTimers needs manualTimers");
      timers.advance(ms);
    },
  };
}
