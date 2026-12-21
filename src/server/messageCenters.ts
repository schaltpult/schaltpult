// One MessageCenter per project for the standalone server (messages refactor 3A).
// The centers live as long as the server: a message raised for a project reaches
// every tab bound to it, however many connect, reconnect or close. Publishing
// rides the existing per-project broadcast hub; each connection turns the event
// into a `message/*` frame for its own socket (and applies the acting-tab and
// origin rules from the event). Dismissals are saved once for the whole server,
// with each key scoped by its project.

import type { Log } from "../util/log.js";
import type { DismissalStore } from "../messages/dismissals.js";
import { createMessageCenter } from "../messages/messageCenter.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { ProjectEvents } from "./projectEvents.js";

export type ProjectMessageCenters = {
  /** The project's center, created on first use. */
  forProject(projectId: string): MessageCenter;
  /** The center when one exists (a handler never creates one for a forged project). */
  existing(projectId: string): MessageCenter | undefined;
};

/** A project's view of the shared dismissal store: keys are prefixed by project. */
function scopedDismissals(projectId: string, store: DismissalStore): DismissalStore {
  const scoped = (key: string): string => `${projectId}\u0000${key}`;
  return {
    has: (key, episode) => store.has(scoped(key), episode),
    add: (key, episode, expiresAt) => store.add(scoped(key), episode, expiresAt),
  };
}

export function createProjectMessageCenters(options: {
  projectEvents: ProjectEvents;
  dismissals: DismissalStore;
  now?: () => number;
  log?: Log;
}): ProjectMessageCenters {
  const now = options.now ?? Date.now;
  const centers = new Map<string, MessageCenter>();
  return {
    forProject(projectId) {
      let center = centers.get(projectId);
      if (center === undefined) {
        center = createMessageCenter({
          now,
          ...(options.log === undefined ? {} : { log: options.log }),
          dismissals: scopedDismissals(projectId, options.dismissals),
          publish: (frame, target) => options.projectEvents.publish(projectId, {
            t: "messages/frame",
            projectId,
            frame,
            ...(target?.targetTabId === undefined ? {} : { targetTabId: target.targetTabId }),
            ...(target?.originTabId === undefined ? {} : { originTabId: target.originTabId }),
          }),
        });
        centers.set(projectId, center);
      }
      return center;
    },
    existing: (projectId) => centers.get(projectId),
  };
}
