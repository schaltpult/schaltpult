// The worktrees of the open project: read when the user opens their page, made
// and removed when they ask. One request at a time; a change waits for a
// running request of the same project and is dropped when the project changed.

import { decodeWorktrees, type WorktreesAnswer } from "../wire/worktrees.js";
import type { ProjectPollContext } from "./projectPoll.js";

const LIST_TIMEOUT_MS = 60_000;
/** Longer than the server lets git work. */
const WORK_TIMEOUT_MS = 6 * 60_000;

export type CreatedWorktree = NonNullable<WorktreesAnswer["created"]> & { readonly warning?: string };

export type ProjectWorktrees = {
  /** The last answer for the open project; undefined until there is one. */
  answer(): WorktreesAnswer | undefined;
  busy(): boolean;
  load(): Promise<void>;
  /** The new worktree; undefined when `answer` holds a problem or the project changed while waiting. */
  create(name: string): Promise<CreatedWorktree | undefined>;
  remove(path: string): Promise<void>;
};

export function createProjectWorktrees(ctx: Pick<ProjectPollContext, "http" | "projectId" | "changed">): ProjectWorktrees {
  let known: { readonly projectId: string; readonly answer: WorktreesAnswer } | undefined;
  type Working = { readonly projectId: string; readonly done: Promise<void> };
  let working: Working | undefined;

  async function run(projectId: string, request: (projectId: string) => ReturnType<typeof ctx.http>): Promise<WorktreesAnswer | undefined> {
    let release!: () => void;
    const mine: Working = { projectId, done: new Promise<void>(resolve => { release = resolve; }) };
    working = mine;
    ctx.changed();
    let answer: WorktreesAnswer | undefined;
    try {
      try {
        const response = await request(projectId);
        if (response.ok) answer = decodeWorktrees(await response.json());
      } catch { /* said as failed */ }
      if (working !== mine) return undefined;
      working = undefined;
      // What was there stays on the screen when nobody answered.
      known = { projectId, answer: answer ?? { worktrees: known?.projectId === projectId ? known.answer.worktrees : [], problem: "failed" } };
      ctx.changed();
      return ctx.projectId() === projectId ? known.answer : undefined;
    } finally {
      release();
    }
  }

  async function ask(request: (projectId: string) => ReturnType<typeof ctx.http>, wait: boolean): Promise<WorktreesAnswer | undefined> {
    const projectId = ctx.projectId();
    if (projectId === undefined) return undefined;
    if (wait) {
      for (;;) {
        const current = working;
        if (current === undefined || current.projectId !== projectId) break;
        await current.done;
        if (ctx.projectId() !== projectId) return undefined;
      }
    } else if (working?.projectId === projectId) {
      return undefined;
    }
    if (ctx.projectId() !== projectId) return undefined;
    return run(projectId, request);
  }

  const change = (body: { readonly create: string } | { readonly remove: string }) =>
    ask(projectId => ctx.http("/api/projects/worktrees", { method: "POST", json: { projectId, ...body }, timeoutMs: WORK_TIMEOUT_MS }), true);

  return {
    answer: () => known !== undefined && known.projectId === ctx.projectId() ? known.answer : undefined,
    busy: () => working !== undefined && working.projectId === ctx.projectId(),
    async load() { await ask(projectId => ctx.http(`/api/projects/${encodeURIComponent(projectId)}/worktrees`, { timeoutMs: LIST_TIMEOUT_MS }), false); },
    create: async name => {
      const answer = await change({ create: name });
      if (answer?.created === undefined) return undefined;
      return { ...answer.created, ...(answer.warning === undefined ? {} : { warning: answer.warning }) };
    },
    async remove(path) { await change({ remove: path }); },
  };
}
