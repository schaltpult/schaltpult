// The git state of the open project: the counts for the header, asked now and
// then, and the uncommitted changes with their diffs, asked when the user
// opens them. A server without git answers "unavailable" and nothing is shown.

import { decodeGitChanges, decodeGitStatus, type GitChanges, type GitStatus } from "../wire/gitView.js";
import { createProjectPoll, type ProjectPollContext } from "./projectPoll.js";

/** Longer than the server lets git work. */
const STATUS_TIMEOUT_MS = 25_000;
const CHANGES_TIMEOUT_MS = 60_000;

export type ChangesState = GitChanges | { readonly state: "loading" };

export type ProjectGit = {
  status(): GitStatus | undefined;
  /** The page of changes is offered. */
  offered(): boolean;
  refresh(): void;
  /** What `load` got for the open project. The last answer stays while a new one is on its way. */
  changes(): ChangesState;
  loading(): boolean;
  /** Ends when the changes are there; a second call waits for the first. */
  load(): Promise<void>;
  dispose(): void;
};

export function createProjectGit(ctx: ProjectPollContext): ProjectGit {
  const poll = createProjectPoll<GitStatus>(ctx, {
    route: "git", timeoutMs: STATUS_TIMEOUT_MS, decode: decodeGitStatus,
    same: (before, now) => JSON.stringify(before) === JSON.stringify(now),
  });
  let known: { readonly projectId: string; readonly changes: GitChanges } | undefined;
  let loading: { readonly projectId: string; readonly done: Promise<void> } | undefined;
  let disposed = false;

  function load(): Promise<void> {
    const projectId = ctx.projectId();
    if (disposed || projectId === undefined) return Promise.resolve();
    if (loading?.projectId === projectId) return loading.done;
    let resolve = (): void => {};
    const done = new Promise<void>(settled => { resolve = settled; });
    const mine = { projectId, done };
    loading = mine;
    ctx.changed();
    void read(mine).finally(resolve);
    return done;
  }

  async function read(mine: NonNullable<typeof loading>): Promise<void> {
    const { projectId } = mine;
    let changes: GitChanges = { state: "failed" };
    try {
      const response = await ctx.http(`/api/projects/${encodeURIComponent(projectId)}/changes`, { timeoutMs: CHANGES_TIMEOUT_MS });
      if (response.ok) changes = decodeGitChanges(await response.json());
    } catch { /* said as failed */ }
    if (loading !== mine) return;
    loading = undefined;
    if (disposed) return;
    known = { projectId, changes };
    ctx.changed();
    poll.refresh();
  }

  return {
    status: poll.value,
    offered: () => (poll.value()?.state ?? "unavailable") !== "unavailable",
    refresh: poll.refresh,
    changes: () => known !== undefined && known.projectId === ctx.projectId() ? known.changes : { state: "loading" },
    loading: () => loading !== undefined && loading.projectId === ctx.projectId(),
    load,
    dispose() { disposed = true; poll.dispose(); },
  };
}
