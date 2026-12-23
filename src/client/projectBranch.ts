// The git branch of the open project. The client asks now and then, because an
// agent or another program can change it at any time.

import { fieldsOf } from "../util/guards.js";
import type { ClientHttp, ClientTimers } from "./ports.js";

const INTERVAL_MS = 5_000;

export type ProjectBranch = {
  /** Undefined: not known, or the project is not in a git repository. */
  text(): string | undefined;
  /** Ask now, for the project that is open now. */
  refresh(): void;
  dispose(): void;
};

export function createProjectBranch(ctx: {
  readonly http: ClientHttp;
  readonly timers: ClientTimers;
  /** Undefined while there is no open project or nobody looks. */
  projectId(): string | undefined;
  changed(): void;
}): ProjectBranch {
  let known: { readonly projectId: string; readonly text: string | undefined } | undefined;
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
        const response = await ctx.http(`/api/projects/${encodeURIComponent(projectId)}/branch`, { timeoutMs: INTERVAL_MS });
        if (disposed || mine !== asked) return;
        if (response.ok) {
          const { branch, detached } = fieldsOf(await response.json());
          if (disposed || mine !== asked) return;
          const text = typeof branch !== "string" || branch === "" ? undefined : detached === true ? `detached at ${branch}` : branch;
          const news = known?.projectId !== projectId || known.text !== text;
          known = { projectId, text };
          if (news) ctx.changed();
        } else if (response.status === 404) return; // a server that does not tell
      } catch { /* the last answer stays */ }
    }
    if (!disposed && mine === asked) timer = ctx.timers.schedule(INTERVAL_MS, () => { void ask(); });
  }

  return {
    text: () => known !== undefined && known.projectId === ctx.projectId() ? known.text : undefined,
    refresh: () => { if (!disposed) void ask(); },
    dispose() {
      disposed = true;
      if (timer !== undefined) ctx.timers.cancel(timer);
    },
  };
}
