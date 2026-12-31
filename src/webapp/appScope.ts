// What one running app holds of its document. The document outlives the app
// when the tab changes its project, so everything that would reach a later app
// (page listeners, timers, answers, the socket) goes through here and ends with
// `dispose()`.

import type { ClientHttp, ClientResponse, ClientTimers, OpenClientSocket } from "../client/ports.js";
import { browserHttp, browserTimers, openBrowserSocket } from "./browserPorts.js";

/** One app-owned surface: `mount` runs once; `dispose` runs at the end. */
export type Feature = {
  mount?(): void;
  dispose?(): void;
};

type AppScope = {
  /** For `addEventListener` on the window, the document or a media query. */
  readonly signal: AbortSignal;
  readonly http: ClientHttp;
  readonly timers: ClientTimers;
  readonly openSocket: OpenClientSocket;
  disposed(): boolean;
  /** Runs once at the end, the latest first. */
  onDispose(run: () => void): void;
  /** Adopt a feature: its `dispose` joins the one cleanup order. */
  adopt(feature: Feature): void;
  dispose(): void;
};

type AppPorts = { readonly http: ClientHttp; readonly timers: ClientTimers; readonly openSocket: OpenClientSocket };

export function createAppScope(ports: AppPorts = { http: browserHttp, timers: browserTimers, openSocket: openBrowserSocket }): AppScope {
  const abort = new AbortController();
  const timers = new Set<unknown>();
  const cleanups: (() => void)[] = [];
  let over = false;

  /** After the end it never settles: also a rejection would run code of the old
   * app, and that clears hints which by then belong to the new one. */
  const whileAlive = <T>(work: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    work.then(value => { if (!over) resolve(value); }, (error: unknown) => { if (!over) reject(error); });
  });

  return {
    signal: abort.signal,
    http: async (path, request) => {
      const response = await whileAlive(ports.http(path, request));
      return { ok: response.ok, status: response.status, ...(response.headers === undefined ? {} : { headers: response.headers }), json: () => whileAlive(response.json()) } satisfies ClientResponse;
    },
    timers: {
      now: ports.timers.now,
      schedule(delayMs, run) {
        if (over) return undefined;
        const handle = ports.timers.schedule(delayMs, () => { timers.delete(handle); run(); });
        timers.add(handle);
        return handle;
      },
      cancel(handle) {
        timers.delete(handle);
        ports.timers.cancel(handle);
      },
    },
    openSocket(events) {
      const socket = ports.openSocket({
        message: data => { if (!over) events.message(data); },
        close: code => { if (!over) events.close(code); },
      });
      cleanups.push(() => socket.close());
      return socket;
    },
    disposed: () => over,
    onDispose: run => { cleanups.push(run); },
    adopt: feature => {
      if (feature.dispose !== undefined) cleanups.push(() => feature.dispose!());
    },
    dispose() {
      if (over) return;
      over = true;
      abort.abort();
      for (const handle of timers) ports.timers.cancel(handle);
      timers.clear();
      for (const run of cleanups.splice(0).reverse()) run();
    },
  };
}
