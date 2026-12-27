// The browser shell's Agents-view bridge. Every
// shared-renderer intent is routed here before it reaches the host.
// `agents/add` opens agent management locally; a copy intent with a full row identity is
// consumed and its outcome comes from the page's one copy helper, posted back
// as agents/copy-result after the write settled. Every other intent is
// forwarded unchanged. No second
// copy helper exists — outcomes derive only from BrowserActions.

import type { ClientCommand } from "../wire/clientCommands.js";
import type { AgentsIntent } from "../agentsView/contract.js";
import type { BrowserActions, CopyOutcome } from "./browserActions.js";

export type AgentsBridge = {
  route(intent: AgentsIntent): Promise<void>;
  /** Stop reporting: a copy result settling after the view unmounted is
   * dropped instead of posted to a host that no longer has the row. */
  dispose(): void;
};

export function createAgentsBridge(args: {
  post(message: ClientCommand): void;
  actions: Pick<BrowserActions, "copyText">;
  /** The shell's agent-management entry; agents/add never reaches the host. */
  openAgentManagement?: () => void;
}): AgentsBridge {
  let disposed = false;

  function post(message: ClientCommand): void {
    if (disposed) return;
    try {
      args.post(message);
    } catch {
      /* a closed host socket never turns an observed outcome into a throw */
    }
  }

  return {
    async route(intent) {
      if (intent.command === "agents/add") {
        args.openAgentManagement?.();
        return;
      }
      if (intent.command !== "agents/copy-session-id") {
        post(intent);
        return;
      }
      const { sessionId, agentName, cwd } = intent;
      // The host correlates the full triple; without it there is no row to
      // carry a status, so the page reports nothing.
      if (agentName === undefined || cwd === undefined) return;
      let outcome: CopyOutcome;
      try {
        outcome = await args.actions.copyText(sessionId);
      } catch {
        outcome = "copy-failed";
      }
      post({ command: "agents/copy-result", agentName, cwd, sessionId, outcome });
    },

    dispose() {
      disposed = true;
    },
  };
}
