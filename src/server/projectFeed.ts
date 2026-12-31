// The one source of the project feed: every project with a live chat, for the
// clients that show another one. It only reads. Nothing here creates a runtime
// or activates an application, and nobody subscribed means no work.

import { activeChildRows, compareGroups, projectCardOf, type ProjectGroup } from "../agentOverview/projectFeed.js";
import { buildRootSnapshot } from "../agentOverview/rootsProjection.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import type { ProjectFactEvent } from "../application/projectFacts.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import type { ProjectRuntimes } from "./projects.js";
import type { ProjectRuntime } from "./projectTypes.js";
import { browserDetailFor, sharedRootFacts } from "./rootChatFacts.js";

export const FEED_INTERVAL_MS = 250;

type ProjectFeedSourceDeps = {
  readonly projects: Pick<ProjectRuntimes, "all" | "onActivated">;
  displayNameFor(projectId: string, agentName: string): string | undefined;
  readonly log: Log;
  /** Monotonic clock (ms). Absent = `performance.now`. */
  now?(): number;
  /** Run once after `ms`; returns the cancel. Absent = `setTimeout`. */
  schedule?(ms: number, run: () => void): () => void;
};

export type ProjectFeedSource = {
  /** `listener` gets the state now and after every change, until the returned
   * function is called. */
  subscribe(listener: (groups: readonly ProjectGroup[]) => void): () => void;
  dispose(): void;
};

/** Text that streams changes nothing a card shows. */
function mayChangeCards(event: ProjectFactEvent): boolean {
  return event.type !== "aggregate" || (event.seam !== "emit" && event.seam !== "onChildOp");
}

/** The activity time moves with every piece of text; alone it is no news. */
const contentKey = (groups: readonly ProjectGroup[]): string =>
  JSON.stringify(groups, (key, value: unknown) => key === "lastActivityAt" ? undefined : value);

export function createProjectFeedSource(deps: ProjectFeedSourceDeps): ProjectFeedSource {
  /** Each subscriber with the state it has. */
  const subscribers = new Map<(groups: readonly ProjectGroup[]) => void, string>();
  const attached = new Map<ProjectRuntime, () => void>();
  const failing = new Set<string>();
  let offActivated: (() => void) | undefined;
  let cancelTimer: (() => void) | undefined;
  let sentAt = Number.NEGATIVE_INFINITY;
  const now = deps.now ?? (() => performance.now());
  const scheduleTimer = deps.schedule ?? ((ms: number, run: () => void): (() => void) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
  });

  function groupOf(runtime: ProjectRuntime): ProjectGroup | undefined {
    const chats = sharedRootFacts(runtime, agentName => deps.displayNameFor(runtime.projectId, agentName));
    if (chats.length === 0) return undefined;
    const shared = runtime.sharedReadStates();
    const trees = new Map(chats.map(({ entry }) => [entry.chatId, entry.chat.subagentTree()]));
    const { cards } = buildRootSnapshot({
      roots: chats.map(({ entry, facts }) => ({ ...facts, stopping: false, unread: shared.unread(entry.chatId), hasDraft: false })),
      selection: { t: "none" },
      detailFor: browserDetailFor,
    });
    return {
      projectId: runtime.projectId,
      name: runtime.displayName,
      directory: runtime.canonicalDir,
      cards: cards.map(card => {
        const tree = trees.get(card.chatId);
        const children = activeChildRows(
          tree === undefined ? [] : flattenSubagentRows(tree),
          childId => shared.childUnread(card.chatId, childId),
        );
        return projectCardOf(card, children);
      }),
    };
  }

  function build(): readonly ProjectGroup[] {
    return deps.projects.all().flatMap(runtime => {
      try {
        const group = groupOf(runtime);
        failing.delete(runtime.projectId);
        return group === undefined ? [] : [group];
      } catch (error) {
        // Said once: the next frames would repeat it.
        if (!failing.has(runtime.projectId)) deps.log.error(`project feed: left out project ${runtime.projectId} (${errorMessage(error)})`);
        failing.add(runtime.projectId);
        return [];
      }
    }).sort(compareGroups);
  }

  function publish(): void {
    cancelTimer = undefined;
    sentAt = now();
    const groups = build();
    const key = contentKey(groups);
    for (const [listener, known] of [...subscribers]) {
      if (known === key || !subscribers.has(listener)) continue;
      subscribers.set(listener, key);
      listener(groups);
    }
  }

  /** The first change goes out at once, the following ones wait their turn. */
  function schedule(): void {
    if (cancelTimer !== undefined || subscribers.size === 0) return;
    cancelTimer = scheduleTimer(Math.max(0, sentAt + FEED_INTERVAL_MS - now()), publish);
  }

  function attach(runtime: ProjectRuntime): void {
    const application = runtime.application();
    if (application === undefined || attached.has(runtime)) return;
    const offs = [
      application.facts.subscribe(event => { if (mayChangeCards(event)) schedule(); }),
      runtime.onTitleChange(schedule),
      runtime.stores().onChange(schedule), // a chat was pinned
      // Only an unread flag flip, never every streamed append.
      runtime.sharedReadStates().onChange(schedule),
    ];
    attached.set(runtime, () => { for (const off of offs) off(); });
  }

  function stop(): void {
    cancelTimer?.();
    cancelTimer = undefined;
    offActivated?.();
    offActivated = undefined;
    for (const detach of attached.values()) detach();
    attached.clear();
  }

  return {
    subscribe(listener) {
      if (subscribers.size === 0) {
        offActivated = deps.projects.onActivated(runtime => { attach(runtime); schedule(); });
        for (const runtime of deps.projects.all()) attach(runtime);
      }
      const groups = build();
      subscribers.set(listener, contentKey(groups));
      listener(groups);
      return () => {
        if (subscribers.delete(listener) && subscribers.size === 0) stop();
      };
    },
    dispose() {
      subscribers.clear();
      stop();
    },
  };
}
