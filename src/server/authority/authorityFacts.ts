// R-auth: the connection's authority facts, out of attachView. The moved body is the
// pre-extraction text; only closure access became the typed port below. It reads live
// state only (lease, bound project, registries, recovery, agents snapshot) and owns none.

import type { ConnectionState } from "../connectionState.js";
import type { ViewChannelDeps } from "../channelDeps.js";
import type { AgentsSession } from "../agentsSession.js";
import type { createConversationRecovery } from "../../host/conversationRecovery.js";
import { liveChat } from "../liveChat.js";
import type { AuthorityFacts } from "./types.js";

/** What the authority facts read from the connection. */
export type AuthorityFactsPort = {
  readonly conn: ConnectionState;
  readonly tabId: string;
  readonly deps: Pick<ViewChannelDeps, "projects">;
  readonly recoveryCtl: Pick<ReturnType<typeof createConversationRecovery>, "restartOffered">;
  readonly agentsSession: Pick<AgentsSession, "validatorState">;
  childIdsByChatOf(projectId: string): Record<string, readonly string[]>;
};

export function createAuthorityFacts(port: AuthorityFactsPort): () => AuthorityFacts {
  const { conn, tabId, deps, recoveryCtl, agentsSession, childIdsByChatOf } = port;
  /** The single authorization chain: authority facts + shared intent state. */
  function authorityFacts(): AuthorityFacts {
    return {
      lease: () => conn.lease,
      browsing: () => conn.browsing,
      tabId: () => tabId,
      boundProjectId: () => conn.boundProjectId,
      projectExists: projectId => deps.projects.get(projectId) !== undefined,
      chatExists: (projectId, chatId) => {
        const application = deps.projects.get(projectId)?.application();
        return application !== undefined && application.registry.get(chatId) !== undefined;
      },
      // The narrow bridge for overview/restart-request — the same
      // per-connection lease the chat-surface intent reads.
      restartOfferedChatIds: projectId => {
        const application = deps.projects.get(projectId)?.application();
        return application === undefined
          ? []
          : application.registry.all().map(entry => entry.chatId).filter(chatId => recoveryCtl.restartOffered(chatId));
      },
      // The live aggregate generation is the authority's generation
      // truth — original-owner rule, never the UI's claim. Resolved through
      // the CLAIMED project so membership and identity cannot diverge.
      generationOf: (projectId, chatId) => {
        const chat = liveChat(deps.projects, projectId, chatId);
        return chat?.connectionIdentity()?.generation;
      },
      // The live aggregate's active turn identity is the authority's
      // turn truth — an absent identity retires every captured cancel.
      turnTokenOf: (projectId, chatId) => {
        const identity = liveChat(deps.projects, projectId, chatId)?.turnIdentity();
        return identity?.status === "active" ? identity.turnToken : undefined;
      },
      // Strict typed ownership — the pending root card's wire id must
      // equal the envelope's requestId (42 and "42" never alias). The claim must name ONE card — requestId,
      // interactionId and child identity are looked up together, so a
      // requestId of card A can never authorize acting on card B.
      // elicitation cards are chat-owned requests too — any tab of the
      // project may answer; no tab identity gates resolution.
      requestOwnerOf: (projectId, chatId, requestId, interactionId, childId) => {
        const chat = liveChat(deps.projects, projectId, chatId);
        if (!chat) return "unknown";
        const card = chat.pendingInteractions().find(c =>
          (c.kind === "permission" || c.kind === "elicitation") &&
          (c.wireRequestId ?? c.requestId) === requestId &&
          c.interactionId === interactionId &&
          (c.child?.childId ?? undefined) === childId);
        return card !== undefined ? "live" : "unknown";
      },
      // Retry authority reads the live runtime flow
      // plus the owning aggregate's one retention predicate — never UI state.
      authRetryable: (projectId, chatId) => {
        const runtime = deps.projects.get(projectId);
        const flow = runtime?.auth();
        if (flow === undefined) return false;
        const state = flow.state(chatId);
        if (state === undefined || state === "agent-running") return false;
        const chat = runtime?.application()?.registry.get(chatId)?.chat;
        return chat?.retainedEstablishment() ?? false;
      },
      authFlowState: (projectId, chatId) => deps.projects.get(projectId)?.auth()?.state(chatId),
      // Live root membership of the claimed project — never a client
      // claim, never the bound project's set for another project's command.
      openChatIds: projectId =>
        deps.projects.get(projectId)?.application()?.registry.all().map(entry => entry.chatId) ?? [],
      // Announced real child ids per live root.
      childIdsByChat: projectId => childIdsByChatOf(projectId),
      // The append-recorded timeline revision bounds an ack.
      timelineRevisionOf: (projectId, chatId) =>
        deps.projects.get(projectId)?.application()?.facts.chat(chatId)?.timelineRevision,
      // The child's live revision bounds a child ack.
      // An unknown child has no recorded op; 0 is its empty snapshot baseline
      // and every positive claim beyond it is refused.
      childRevisionOf: (projectId, chatId, childId) => {
        const facts = deps.projects.get(projectId)?.application()?.facts.chat(chatId);
        return facts === undefined ? undefined : facts.childRevisions[childId] ?? 0;
      },
      // The root this tab presents — the resync authority's
      // host-confirmed claim.
      surfacedChatId: () => {
        const surface = conn.context?.surface;
        return surface !== undefined && (surface.kind === "chat" || surface.kind === "stopped")
          ? surface.chatId
          : undefined;
      },
      // The child this connection displays right now.
      displayedChildId: () => (conn.view === "show-child" ? conn.displayedChild?.childId : undefined),
      // The Agents family's membership truth is THIS
      // connection's last posted snapshot. A claimed project that is not the
      // bound one gets an empty state, so a foreign agent is refused.
      agentsState: projectId => projectId === conn.boundProjectId
        ? agentsSession.validatorState()
        : { agentNames: [], sessionIds: [], sessionRows: [] },
    };
  }
  return authorityFacts;
}
