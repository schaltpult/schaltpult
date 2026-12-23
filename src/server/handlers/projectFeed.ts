// A connection's subscription to the chats of the other projects. It belongs to
// the connection, not to the project the connection is bound to.

import type { ProjectFeedFrame } from "../../agentOverview/projectFeed.js";
import type { AuthorizedCommand } from "../authority/types.js";
import type { ProjectFeedSource } from "../projectFeed.js";

export const PROJECT_FEED_COMMANDS = ["projects/feed-subscribe", "projects/feed-unsubscribe"] as const;

type ProjectFeedAuthorized = Extract<AuthorizedCommand, { command: (typeof PROJECT_FEED_COMMANDS)[number] }>;

export type ProjectFeedHandlers = {
  handle(authorized: ProjectFeedAuthorized): void;
  dispose(): void;
};

export function createProjectFeedHandlers(ctx: {
  readonly source: Pick<ProjectFeedSource, "subscribe">;
  post(frame: ProjectFeedFrame): void;
}): ProjectFeedHandlers {
  let unsubscribe: (() => void) | undefined;
  let rev = 0;
  function dispose(): void {
    unsubscribe?.();
    unsubscribe = undefined;
  }
  return {
    handle({ command }) {
      // Subscribing again answers with the whole state again.
      dispose();
      if (command === "projects/feed-subscribe") {
        unsubscribe = ctx.source.subscribe(groups => ctx.post({ t: "projects/feed", rev: ++rev, groups }));
      }
    },
    dispose,
  };
}
