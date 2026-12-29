// The one WebSocket client for the real-server suites. `openSocket` makes the
// authenticated socket, `createFrameClient` owns the frame log, waiter set and
// cleanup shared by connectClient, openView and fakeRootChannel. A timeout
// always names the last 25 frames so a failure shows what arrived.
import WebSocket from "ws";
import type { IncomingMessage } from "node:http";

export type Frame = Record<string, unknown>;

export type FrameClient<T extends Frame = Frame> = {
  ws: WebSocket;
  frames: T[];
  send(message: Record<string, unknown>): void;
  /** A type-guard predicate narrows the resolved frame. */
  waitFor<U extends T>(predicate: (frame: T) => frame is U, label: string, from?: number, timeoutMs?: number): Promise<U>;
  waitFor(predicate: (frame: T) => boolean, label: string, from?: number, timeoutMs?: number): Promise<T>;
  /** Round-trip barrier: send a cheap always-answered read (`diagnostics/read`)
   *  and await its reply. Commands on one socket are handled in order, so when
   *  this resolves every frame caused by earlier commands has been received.
   *  Answers the barrier reply's frame index. */
  sync(projectId?: string, timeoutMs?: number): Promise<number>;
  /** `sync`, then assert no frame from `from` (other than the barrier's own
   *  reply) satisfies `predicate`; throws naming the offenders. */
  assertNoFrame(from: number, predicate: (frame: T) => boolean, label: string, projectId?: string, timeoutMs?: number): Promise<void>;
  /** Detach the client's listeners and reject pending waiters. */
  dispose(): void;
  /** Dispose, then close the socket gracefully. */
  close(): void;
  /** Dispose, then terminate the socket immediately. */
  terminate(): void;
  /** Close the socket and resolve on its close handshake: messages sent before
   *  the close frame were processed in order, so the frame log is final. */
  closeAndWait(): Promise<void>;
};

export type WsClient = FrameClient & {
  /** This connection's own 16-hex identity, from its authorized session/status frame; empty when `awaitStatus` is false. */
  tabId: string;
};

export type ConnectOptions = {
  /** Default `waitFor` timeout in ms; also bounds the authorization wait. Default 15_000. */
  timeoutMs?: number;
  /** Wait for the authorized `session/status` frame before resolving. Default true. */
  awaitStatus?: boolean;
};

export type SocketOptions = {
  /** Extra headers merged after the default `{ origin, cookie }`. */
  headers?: Record<string, string>;
  /** Send only `headers` (no default `origin`/`cookie`); raw upgrade probes. Default true. */
  includeDefaultHeaders?: boolean;
  /** Observe an HTTP upgrade refusal; the response is consumed first. */
  onUnexpectedResponse?: (response: IncomingMessage) => void;
};

/** Open an authenticated `/api/stream` socket. */
export function openSocket(origin: string, cookie: string, options: SocketOptions = {}): WebSocket {
  const headers: Record<string, string> = options.includeDefaultHeaders === false
    ? { ...options.headers }
    : { origin, cookie, ...options.headers };
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers });
  if (options.onUnexpectedResponse !== undefined) {
    const onUnexpectedResponse = options.onUnexpectedResponse;
    ws.on("unexpected-response", (_request, response) => {
      response.resume();
      onUnexpectedResponse(response);
    });
  }
  return ws;
}

export type FrameClientOptions<T extends Frame> = {
  timeoutMs?: number;
  /** Parse one message; return undefined to skip it (e.g. malformed). */
  parse?: (data: WebSocket.RawData) => T | undefined;
};

type Waiter<T extends Frame> = {
  predicate: (frame: T) => boolean;
  from: number;
  label: string;
  resolve(frame: T): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
};

/** Own a socket's frame log and waiters: timeout/close/error remove their
 *  waiters and reject them, and `dispose` detaches every listener. */
export function createFrameClient<T extends Frame = Frame>(
  ws: WebSocket,
  options: FrameClientOptions<T> = {},
): FrameClient<T> {
  const defaultTimeoutMs = options.timeoutMs ?? 15_000;
  const parse = options.parse ?? ((data: WebSocket.RawData) => JSON.parse(data.toString()) as T);
  const frames: T[] = [];
  const waiters = new Set<Waiter<T>>();
  const rejectAll = (error: Error): void => {
    for (const waiter of [...waiters]) {
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  };
  const onMessage = (data: WebSocket.RawData): void => {
    const frame = parse(data);
    if (frame === undefined) return;
    frames.push(frame);
    const index = frames.length - 1;
    for (const waiter of [...waiters]) {
      if (index < waiter.from || !waiter.predicate(frame)) continue;
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    }
  };
  const onClose = (): void => { rejectAll(new Error("socket closed while waiting")); };
  const onError = (error: Error): void => { rejectAll(error instanceof Error ? error : new Error(String(error))); };
  ws.on("message", onMessage);
  ws.on("close", onClose);
  ws.on("error", onError);
  function waitFor<U extends T>(predicate: (frame: T) => frame is U, label: string, from?: number, timeoutMs?: number): Promise<U>;
  function waitFor(predicate: (frame: T) => boolean, label: string, from?: number, timeoutMs?: number): Promise<T>;
  function waitFor(predicate: (frame: T) => boolean, label: string, from = 0, timeoutMs = defaultTimeoutMs): Promise<T> {
    const seen = frames.findIndex((frame, index) => index >= from && predicate(frame));
    if (seen >= 0) return Promise.resolve(frames[seen]);
    return new Promise<T>((resolve, reject) => {
      const entry = {
        predicate,
        from,
        label,
        resolve: (frame: T) => resolve(frame),
        reject,
        timer: setTimeout(() => {
          waiters.delete(entry);
          const trace = frames.slice(-25).map(frame => `${String(frame.t ?? frame.type)}:${String(frame.view ?? "")}:${String(frame.chatId ?? "")}`);
          reject(new Error(`timed out waiting for ${label} (recent frames: ${trace.join(" | ")})`));
        }, timeoutMs),
      };
      waiters.add(entry);
    });
  }
  const client: FrameClient<T> = {
    ws,
    frames,
    send: message => ws.send(JSON.stringify(message)),
    waitFor,
    async sync(projectId, timeoutMs) {
      const from = frames.length;
      client.send(projectId === undefined ? { command: "diagnostics/read" } : { command: "diagnostics/read", projectId });
      await client.waitFor(frame => (frame as Frame).t === "diagnostics", "sync barrier (diagnostics/read)", from, timeoutMs);
      return frames.findIndex((frame, index) => index >= from && (frame as Frame).t === "diagnostics");
    },
    async assertNoFrame(from, predicate, label, projectId, timeoutMs) {
      const replyIndex = await client.sync(projectId, timeoutMs);
      const offenders = frames.filter((frame, index) => index >= from && index !== replyIndex && predicate(frame));
      if (offenders.length > 0) {
        throw new Error(`${label}: received ${offenders.length} unexpected frame(s): ${offenders.map(frame => String((frame as Frame).t)).join(", ")}`);
      }
    },
    dispose() {
      rejectAll(new Error("socket client disposed"));
      ws.off("message", onMessage);
      ws.off("close", onClose);
      ws.off("error", onError);
    },
    close() {
      client.dispose();
      ws.close();
    },
    terminate() {
      client.dispose();
      ws.terminate();
    },
    closeAndWait() {
      return new Promise<void>(resolve => {
        const finish = (): void => {
          client.dispose();
          resolve();
        };
        if (ws.readyState === ws.CLOSED) {
          finish();
          return;
        }
        ws.once("close", finish);
        ws.close();
      });
    },
  };
  return client;
}

export async function connectClient(origin: string, cookie: string, options: ConnectOptions = {}): Promise<WsClient> {
  const defaultTimeoutMs = options.timeoutMs ?? 15_000;
  const ws = openSocket(origin, cookie);
  const client = createFrameClient(ws, { timeoutMs: defaultTimeoutMs });
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
  } catch (error) {
    client.terminate();
    throw error;
  }
  const result: WsClient = { ...client, tabId: "" };
  if (options.awaitStatus === false) return result;
  try {
    const status = await result.waitFor(frame => frame.type === "session/status", "authorized frame");
    result.tabId = String(status.tabId);
  } catch (error) {
    result.close();
    throw error;
  }
  return result;
}

/** Resolve with the first frame (already received or still to come) that
 *  satisfies `predicate`; rejects after `timeoutMs` naming every frame seen.
 *  For callers that own their socket and frame list: `connectClient`'s own
 *  `waitFor` is the richer client. */
export function waitForFrame(
  ws: WebSocket,
  frames: readonly Frame[],
  predicate: (frame: Frame) => boolean,
  timeoutMs = 5000,
): Promise<Frame> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMessage);
      reject(new Error(`timed out; saw ${JSON.stringify(frames)}`));
    }, timeoutMs);
    const check = (frame: Frame): void => {
      if (!predicate(frame)) return;
      clearTimeout(timer);
      ws.off("message", onMessage);
      resolve(frame);
    };
    const onMessage = (data: WebSocket.RawData): void => { check(JSON.parse(data.toString()) as Frame); };
    for (const frame of frames) check(frame);
    ws.on("message", onMessage);
  });
}
