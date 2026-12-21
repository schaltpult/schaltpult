// The authorized WebSocket view used by the real-server suites. Frames are
// collected from the first message so a test can scan history as well as wait.

import WebSocket from "ws";
import type { HostMessage } from "../../src/wire/protocol.js";

export type Message = Record<string, unknown>;

export type View = {
  send(message: Message): void;
  messages: HostMessage[];
  close(): void;
};

export function openView(fx: { origin: string; cookie: string }): Promise<View> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${fx.origin.replace("http:", "ws:")}/api/stream`, { headers: { origin: fx.origin, cookie: fx.cookie } });
    const messages: HostMessage[] = [];
    ws.on("message", data => { try { messages.push(JSON.parse(data.toString())); } catch { /* ignore */ } });
    ws.on("open", () => resolve({ send: m => ws.send(JSON.stringify(m)), messages, close: () => ws.close() }));
    ws.on("unexpected-response", (_req, res) => { res.resume(); reject(new Error(`upgrade refused: ${res.statusCode}`)); });
    ws.on("error", reject);
  });
}
