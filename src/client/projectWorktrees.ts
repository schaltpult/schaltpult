// The worktrees of the open project: read when the user opens their page, made
// and removed when they ask. One request at a time.

import { decodeWorktrees, type WorktreesAnswer } from "../wire/worktrees.js";
import type { ProjectPollContext } from "./projectPoll.js";

const LIST_TIMEOUT_MS = 60_000;
/** Longer than the server lets git work. */
const WORK_TIMEOUT_MS = 6 * 60_000;

export type ProjectWorktrees = {
  /** The last answer for the open project; undefined until there is one. */
  answer(): WorktreesAnswer | undefined;
  busy(): boolean;
  load(): Promise<void>;
  /** The new worktree; undefined when `answer` holds a problem or another request runs. */
  create(name: string): Promise<WorktreesAnswer["created"]>;
  remove(path: string): Promise<void>;
};

export function createProjectWorktrees(ctx: Pick<ProjectPollContext, "http" | "projectId" | "changed">): ProjectWorktrees {
  let known: { readonly projectId: string; readonly answer: WorktreesAnswer } | undefined;
  let working: { readonly projectId: string } | undefined;

  async function ask(request: (projectId: string) => ReturnType<typeof ctx.http>): Promise<WorktreesAnswer | undefined> {
    const projectId = ctx.projectId();
    if (projectId === undefined || working?.projectId === projectId) return undefined;
    const mine = { projectId };
    working = mine;
    ctx.changed();
    let answer: WorktreesAnswer | undefined;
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
  }

  const change = (body: { readonly create: string } | { readonly remove: string }) =>
    ask(projectId => ctx.http("/api/projects/worktrees", { method: "POST", json: { projectId, ...body }, timeoutMs: WORK_TIMEOUT_MS }));

  return {
    answer: () => known !== undefined && known.projectId === ctx.projectId() ? known.answer : undefined,
    busy: () => working !== undefined && working.projectId === ctx.projectId(),
    async load() { await ask(projectId => ctx.http(`/api/projects/${encodeURIComponent(projectId)}/worktrees`, { timeoutMs: LIST_TIMEOUT_MS })); },
    create: async name => (await change({ create: name }))?.created,
    async remove(path) { await change({ remove: path }); },
  };
}
