// The shared client core's platform pieces, for a browser tab.

import type { ClientHttp, ClientTimers, OpenClientSocket } from "../client/ports.js";

export const browserHttp: ClientHttp = (path, request = {}) => fetch(path, {
  method: request.method ?? "GET",
  cache: "no-store",
  ...(request.json === undefined ? {} : {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request.json),
  }),
  ...(request.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(request.timeoutMs) }),
});

export const openBrowserSocket: OpenClientSocket = events => {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/stream`);
  ws.addEventListener("message", event => events.message(event.data));
  ws.addEventListener("close", event => events.close(event.code));
  return ws;
};

export const browserTimers: ClientTimers = {
  now: () => performance.now(),
  schedule: (ms, run) => setTimeout(run, ms),
  cancel: handle => clearTimeout(handle as number),
};
