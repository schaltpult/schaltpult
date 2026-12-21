// The one WebSocket client for the real-server suites. The copies it replaces
// had drifted apart; the knobs that carry behaviour are explicit options, and a
// timeout always names the last 25 frames so a failure shows what arrived.
import WebSocket from "ws";

export type Frame = Record<string, unknown>;

export type WsClient = {
  ws: WebSocket;
  frames: Frame[];
  /** This connection's own 16-hex identity, from its authorized session/status frame; empty when `awaitStatus` is false. */
  tabId: string;
  send(message: Record<string, unknown>): void;
  waitFor(predicate: (frame: Frame) => boolean, label: string, from?: number, timeoutMs?: number): Promise<Frame>;
};

export type ConnectOptions = {
  /** Default `waitFor` timeout in ms; also bounds the authorization wait. Default 15_000. */
  timeoutMs?: number;
  /** Wait for the authorized `session/status` frame before resolving. Default true. */
  awaitStatus?: boolean;
};

export async function connectClient(origin: string, cookie: string, options: ConnectOptions = {}): Promise<WsClient> {
  const defaultTimeoutMs = options.timeoutMs ?? 15_000;
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
  const frames: Frame[] = [];
  const waiters = new Set<{ predicate: (frame: Frame) => boolean; from: number; resolve: (frame: Frame) => void }>();
  ws.on("message", data => {
    const frame = JSON.parse(data.toString()) as Frame;
    frames.push(frame);
    const index = frames.length - 1;
    for (const waiter of [...waiters]) {
      if (index < waiter.from || !waiter.predicate(frame)) continue;
      waiters.delete(waiter);
      waiter.resolve(frame);
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
  } catch (error) {
    ws.terminate();
    throw error;
  }
  const client: WsClient = {
    ws,
    frames,
    tabId: "",
    send: message => ws.send(JSON.stringify(message)),
    waitFor(predicate, label, from = 0, timeoutMs = defaultTimeoutMs) {
      const seen = frames.findIndex((frame, index) => index >= from && predicate(frame));
      if (seen >= 0) return Promise.resolve(frames[seen]);
      return new Promise<Frame>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(entry);
          const trace = frames.slice(-25).map(frame => `${String(frame.t ?? frame.type)}:${String(frame.view ?? "")}:${String(frame.chatId ?? "")}`);
          reject(new Error(`timed out waiting for ${label} (recent frames: ${trace.join(" | ")})`));
        }, timeoutMs);
        const entry = {
          predicate,
          from,
          resolve: (frame: Frame) => {
            clearTimeout(timer);
            resolve(frame);
          },
        };
        waiters.add(entry);
      });
    },
  };
  if (options.awaitStatus === false) return client;
  try {
    const status = await client.waitFor(frame => frame.type === "session/status", "authorized frame");
    client.tabId = String(status.tabId);
  } catch (error) {
    ws.close();
    throw error;
  }
  return client;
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
    const timer = setTimeout(() => reject(new Error(`timed out; saw ${JSON.stringify(frames)}`)), timeoutMs);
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
