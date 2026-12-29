// The facts of a project's live chats that are the same for every connection.
// The overview of the open project adds what belongs to one tab (read state,
// draft, a stop under way); the project feed must not have any of that.

import type { RootFacts } from "../agentOverview/rootsProjection.js";
import { rootFactsFrom, type SharedRootFacts } from "../agentOverview/rootFacts.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { ProjectRuntime } from "./projectTypes.js";

/** The browser's truthful signing-in detail — never a terminal instruction. */
const BROWSER_SIGNING_IN_DETAIL = "Open this conversation to sign in.";

/** The browser signed-in conversation is in the page, not a terminal. */
export function browserDetailFor(root: Pick<RootFacts, "lifecycle">, detail: string | undefined): string | undefined {
  return root.lifecycle.phase === "authenticating" ? BROWSER_SIGNING_IN_DETAIL : detail;
}

export function sharedRootFacts(
  runtime: Pick<ProjectRuntime, "application" | "titles"> & Partial<Pick<ProjectRuntime, "stores">>,
  displayNameFor: ((agentName: string) => string | undefined) | undefined,
): { readonly entry: ChatRegistryEntry; readonly facts: SharedRootFacts }[] {
  const application = runtime.application();
  if (application === undefined) return [];
  const titles = runtime.titles();
  return application.facts.all().flatMap(facts => {
    const entry = application.registry.get(facts.chatId);
    if (entry === undefined) return [];
    const state = entry.chat.state();
    const userTitle = titles.titleOf(entry.chatId);
    const health = facts.health?.state === "possibly-stalled"
      ? {
          state: "possibly-stalled" as const,
          thresholdSeconds: facts.health.thresholdSeconds,
          secondsSinceProgress: facts.health.secondsSinceProgress,
          dismissed: facts.healthDismissed === true,
          generation: state.turnIdentity?.status === "active" ? state.turnIdentity.generation : 0,
          turnToken: state.turnIdentity?.status === "active" ? state.turnIdentity.turnToken : 0,
        }
      : undefined;
    const pinned = state.sessionId !== undefined
      && runtime.stores?.().recorder.isPinned?.(entry.agentName, entry.cwd, state.sessionId) === true;
    return [{
      entry,
      facts: rootFactsFrom(entry, {
        ...(userTitle !== undefined ? { userTitle } : {}),
        ...(facts.sessionTitle !== undefined ? { sessionTitle: facts.sessionTitle } : {}),
        ordinal: facts.ordinal,
        ...(facts.pendingInteractions !== undefined ? { pendingInteractions: facts.pendingInteractions } : {}),
      }, {
        displayName: displayNameFor?.(entry.agentName) ?? entry.agentName,
        // The shared first-send fact rides onStateChange to every connection.
        creatingSession: facts.state?.creatingSession ?? false,
        pinned,
        ...(health !== undefined ? { health } : {}),
      }),
    }];
  });
}
