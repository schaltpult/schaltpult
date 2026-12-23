// A connection that shows the Agents pane of a project its client is not in. It
// binds the project's facts like any other connection, but gets no tab context:
// it presents no chat, holds no draft and takes nobody's place.

import type { AgentsBrowseFrame } from "../../agentsView/contract.js";
import type { AuthorizedCommand } from "../authority/types.js";
import type { ConnectionState } from "../connectionState.js";
import type { ProjectRuntimes } from "../projects.js";

export const AGENTS_BROWSE_COMMANDS = ["agents/browse"] as const;

type AgentsBrowseAuthorized = Extract<AuthorizedCommand, { command: "agents/browse" }>;

export type AgentsBrowseHandlers = { handle(authorized: AgentsBrowseAuthorized): Promise<void> };

export function createAgentsBrowseHandlers(ctx: {
  readonly projects: Pick<ProjectRuntimes, "acquire" | "get">;
  readonly state: Pick<ConnectionState, "browsing" | "lease">;
  post(frame: AgentsBrowseFrame): void;
  bindProjectFacts(projectId: string): void;
  /** Send the pane whether or not it changed. */
  postAgents(): void;
}): AgentsBrowseHandlers {
  return {
    async handle({ browse }) {
      // Before the first await: nothing else may bind this connection.
      ctx.state.browsing = true;
      const acquired = await ctx.projects.acquire(browse);
      if (ctx.state.lease !== "active") return;
      if (!acquired.ok) return ctx.post({ t: "agents/browse-refused", reason: acquired.reason });
      const { projectId } = acquired.runtime;
      // Forgotten since it was acquired.
      if (ctx.projects.get(projectId) !== acquired.runtime) return ctx.post({ t: "agents/browse-refused", reason: "unknown-project" });
      ctx.post({ t: "agents/browsing", projectId });
      ctx.bindProjectFacts(projectId);
      ctx.postAgents();
    },
  };
}
