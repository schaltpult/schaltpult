// The chats of the other projects, as this client knows them. It subscribes
// anew on every connection: a subscription ends with its socket.

import { PROJECT_FEED_FEATURE, type ProjectFeedFrame, type ProjectGroup } from "../agentOverview/projectFeed.js";
import { framesOf, type ShellFrameHandler } from "./frameHandler.js";
import type { ClientSocket } from "./ports.js";

export type ProjectFeedState = {
  /** Undefined until a server that offers the feed sent it. */
  readonly groups: readonly ProjectGroup[] | undefined;
  /** False while disconnected: the groups are the last ones known. */
  readonly current: boolean;
};

export type ProjectFeed = {
  readonly state: () => ProjectFeedState;
  /** To call for each authorized connection. */
  connected(ws: ClientSocket, features: readonly string[]): void;
  disconnected(): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
};

/** `known`: what an earlier client on this page heard last. It counts as current,
 * because this client connects at once. */
export function createProjectFeed(changed: () => void, known?: readonly ProjectGroup[]): ProjectFeed {
  let state: ProjectFeedState = { groups: known, current: known !== undefined };
  let rev = 0;
  const set = (next: ProjectFeedState): void => { state = next; changed(); };
  return {
    state: () => state,
    connected(ws, features) {
      rev = 0;
      if (features.includes(PROJECT_FEED_FEATURE)) ws.send(JSON.stringify({ command: "projects/feed-subscribe" }));
      // The server was replaced by one that does not know the feed.
      else if (state.groups !== undefined) set({ groups: undefined, current: false });
    },
    disconnected() {
      if (state.current) set({ ...state, current: false });
    },
    // "first": it concerns no project, chat or view of this client.
    frames: framesOf<ProjectFeedFrame>("first", frame => {
      if (!Array.isArray(frame.groups) || typeof frame.rev !== "number" || frame.rev <= rev) return;
      rev = frame.rev;
      set({ groups: frame.groups, current: true });
    }, ["projects/feed"]),
  };
}
