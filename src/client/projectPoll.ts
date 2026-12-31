// One fact about the open project that the server does not push. The client
// asks now and then, because an agent or another program can change it.

import type { ClientHttp, ClientTimers } from "./ports.js";

const INTERVAL_MS = 5_000;

export type ProjectPoll<T> = {
  /** The last answer for the project that is open now. */
  value(): T | undefined;
  /** Ask now, for the project that is open now. */
  refresh(): void;
  dispose(): void;
};

export type ProjectPollContext = {
  readonly http: ClientHttp;
  readonly timers: ClientTimers;
  /** Undefined while there is no open project or nobody looks. */
  projectId(): string | undefined;
  changed(): void;
};

export function createProjectPoll<T>(ctx: ProjectPollContext, source: {
  /** The last part of `/api/projects/<id>/…`. */
  readonly route: string;
  readonly timeoutMs: number;
  decode(body: unknown): T;
  same(before: T | undefined, now: T): boolean;
}): ProjectPoll<T> {
  let known: { readonly projectId: string; readonly value: T } | undefined;
  let timer: unknown;
  let asked = 0;
  let disposed = false;

  async function ask(): Promise<void> {
    const mine = ++asked;
    if (timer !== undefined) ctx.timers.cancel(timer);
    timer = undefined;
    const projectId = ctx.projectId();
    if (projectId !== undefined) {
      try {
        const response = await ctx.http(`/api/projects/${encodeURIComponent(projectId)}/${source.route}`, { timeoutMs: source.timeoutMs });
        if (disposed || mine !== asked) return;
        if (response.ok) {
          const value = source.decode(await response.json());
          if (disposed || mine !== asked) return;
          const news = known?.projectId !== projectId || !source.same(known.value, value);
          known = { projectId, value };
          if (news) ctx.changed();
        } else if (response.status === 404) return; // a server that does not tell
      } catch { /* the last answer stays */ }
    }
    if (!disposed && mine === asked) timer = ctx.timers.schedule(INTERVAL_MS, () => { void ask(); });
  }

  return {
    value: () => known !== undefined && known.projectId === ctx.projectId() ? known.value : undefined,
    refresh: () => { if (!disposed) void ask(); },
    dispose() {
      disposed = true;
      if (timer !== undefined) ctx.timers.cancel(timer);
    },
  };
}
