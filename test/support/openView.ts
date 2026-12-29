// The authorized WebSocket view used by the real-server suites. Frames are
// collected from the first message so a test can scan history as well as wait.
import type { ServerFrame } from "../../src/wire/standaloneFrames.js";
import { createFrameClient, openSocket } from "./wsClient.js";

export type Message = Record<string, unknown>;

export type View = {
  send(message: Message): void;
  messages: ServerFrame[];
  waitFor(predicate: (frame: ServerFrame) => boolean, label: string, from?: number, timeoutMs?: number): Promise<ServerFrame>;
  close(): void;
};

export function openView(fx: { origin: string; cookie: string }): Promise<View> {
  return new Promise((resolve, reject) => {
    const ws = openSocket(fx.origin, fx.cookie, {
      onUnexpectedResponse: (response) => { reject(new Error(`upgrade refused: ${response.statusCode}`)); },
    });
    const client = createFrameClient<ServerFrame>(ws, {
      parse: (data) => {
        try {
          return JSON.parse(data.toString()) as ServerFrame;
        } catch {
          return undefined;
        }
      },
    });
    ws.once("error", reject);
    ws.once("open", () => {
      ws.off("error", reject);
      resolve({
        send: (message) => client.send(message),
        messages: client.frames,
        waitFor: (predicate, label, from, timeoutMs) => client.waitFor(predicate, label, from, timeoutMs),
        close: () => client.close(),
      });
    });
  });
}
