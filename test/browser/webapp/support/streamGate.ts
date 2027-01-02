// Stream routing gates for reconnect-style specs: the first routed socket (or
// none) reaches the real server, later retries are held at the edge and
// released deliberately. Plus the detached Node control socket.
import type { Page, WebSocketRoute } from "@playwright/test";
import WebSocket from "ws";

export type StreamPolicy = "first-open" | "hold-rest" | "hold-all";

export type StreamGateOptions = {
  /** `first-open`: only the first connects; `hold-rest` (default): the first
   *  connects, later sockets are held until released and reconnect freely
   *  afterwards; `hold-all`: every socket is held. */
  policy?: StreamPolicy;
  /** With `hold-rest`, when true new sockets connect immediately. */
  connect?: () => boolean;
};

export type StreamGate = {
  /** Every routed stream socket, in connection order. */
  streams: WebSocketRoute[];
  /** Upstreams (server side) of the sockets that connected. */
  upstreams: WebSocketRoute[];
  /** The oldest held socket, or undefined. */
  readonly held: WebSocketRoute | undefined;
  whenHeld(count?: number, timeoutMs?: number): Promise<void>;
  releaseNext(): void;
  closeLast(code: number, reason?: string): Promise<void>;
};

/** Route `/api/stream` and apply the connection policy. Call before navigation. */
export async function gateStreams(page: Page, options: StreamGateOptions = {}): Promise<StreamGate> {
  const policy = options.policy ?? "hold-rest";
  const streams: WebSocketRoute[] = [];
  const upstreams: WebSocketRoute[] = [];
  const heldQueue: WebSocketRoute[] = [];
  let released = false;
  const openUpstream = (ws: WebSocketRoute): void => { upstreams.push(ws.connectToServer()); };
  await page.routeWebSocket(/\/api\/stream$/, ws => {
    streams.push(ws);
    if (policy === "hold-all") {
      heldQueue.push(ws);
      return;
    }
    if (policy === "first-open") {
      if (streams.length === 1) openUpstream(ws);
      else heldQueue.push(ws);
      return;
    }
    if (streams.length === 1 || released || options.connect?.() === true) openUpstream(ws);
    else heldQueue.push(ws);
  });
  return {
    streams,
    upstreams,
    get held() { return heldQueue[0]; },
    async whenHeld(count = 1, timeoutMs = 10_000) {
      const started = Date.now();
      while (heldQueue.length < count) {
        if (Date.now() - started > timeoutMs) {
          throw new Error(`timed out waiting for ${count} held stream(s) (have ${heldQueue.length})`);
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    },
    releaseNext() {
      const ws = heldQueue.shift();
      if (ws === undefined) throw new Error("no held stream to release");
      released = true;
      openUpstream(ws);
    },
    async closeLast(code, reason = "") {
      const ws = streams.at(-1);
      if (ws === undefined) throw new Error("no routed stream to close");
      await ws.close({ code, reason });
    },
  };
}

export type ControlSocket = {
  ws: WebSocket;
  frames: Record<string, unknown>[];
  send(message: Record<string, unknown>): void;
  waitFor(predicate: (frame: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>>;
  close(): void;
};

/** A detached server-side control socket carrying the page's session cookie. */
export async function rawControlSocket(page: Page, initial?: Record<string, unknown>): Promise<ControlSocket> {
  const cookie = (await page.context().cookies()).find(entry => entry.name.startsWith("schaltpult_session_"));
  const origin = new URL(page.url()).origin;
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, {
    headers: { origin, cookie: `${cookie!.name}=${cookie!.value}` },
  });
  const frames: Record<string, unknown>[] = [];
  ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  const waitFor = async (predicate: (frame: Record<string, unknown>) => boolean, label: string): Promise<Record<string, unknown>> => {
    const started = Date.now();
    for (;;) {
      const found = frames.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() - started > 20_000) throw new Error(`timed out waiting for ${label}: ${frames.map(frame => String(frame.t)).join("|")}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  if (initial !== undefined) ws.send(JSON.stringify(initial));
  return { ws, frames, send: (message: Record<string, unknown>): void => { ws.send(JSON.stringify(message)); }, waitFor, close: () => ws.close() };
}
