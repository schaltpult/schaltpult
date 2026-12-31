// "Continue with another agent": choosing the other agent, building the text
// once, and reporting problems.

import { agentDisplayName, entryFor, type CatalogEntry } from "../discovery/catalog.js";
import type { ContinueScope } from "../domain/continueWith.js";
import { messageText } from "../messages/catalog.js";
import { raiseUnchecked } from "../messages/boundary.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { MessageCode } from "../messages/model.js";
import { hasMessages } from "../presentation/chatMarkdown.js";
import { buildContinueText } from "../presentation/continueWith.js";

export type ContinueAgent = { readonly name: string; readonly displayName: string };

export type ContinueProblem = {
  readonly code: MessageCode;
  readonly params?: unknown;
  readonly text: string;
};

export type ContinuePlan =
  | { readonly ok: true; readonly entry: CatalogEntry; readonly text: string; readonly cut: boolean; readonly cwd: string }
  | { readonly ok: false; readonly problem: ContinueProblem };

/** What a pending launch carries across consent and reconnect. */
export type ContinuePayload = {
  readonly sourceChatId: string;
  readonly text: string;
  readonly cut: boolean;
};

export type ContinueSource = {
  readonly chatId: string;
  readonly agentName: string;
  readonly cwd: string;
  readonly title: string;
  readonly agentDisplayName: string;
  readonly items: readonly object[];
};

/** The agents a project can offer for "Continue with…", without the source chat's agent. */
export function otherAgents(catalog: readonly CatalogEntry[], sourceAgentName: string): ContinueAgent[] {
  return catalog
    .filter(entry => entry.name !== sourceAgentName)
    .map(entry => ({ name: entry.name, displayName: agentDisplayName(catalog, entry.name) }));
}

export function planContinueWith(input: {
  readonly catalog: readonly CatalogEntry[];
  readonly source: ContinueSource;
  readonly targetAgentName: string;
  readonly scope: ContinueScope;
}): ContinuePlan {
  const entry = entryFor(input.catalog, input.targetAgentName);
  if (entry === undefined) {
    const params = { agent: input.targetAgentName };
    return {
      ok: false,
      problem: {
        code: "configuration.missing-agent-definition",
        params,
        text: messageText("configuration.missing-agent-definition", params),
      },
    };
  }
  if (entry.name === input.source.agentName) {
    return {
      ok: false,
      problem: { code: "continue.same-agent", text: messageText("continue.same-agent") },
    };
  }
  if (!hasMessages(input.source.items)) {
    return {
      ok: false,
      problem: { code: "continue.no-messages", text: messageText("continue.no-messages") },
    };
  }
  const built = buildContinueText(
    input.source.items,
    { title: input.source.title, agent: input.source.agentDisplayName },
    input.scope,
  );
  return { ok: true, entry, text: built.text, cut: built.cut, cwd: input.source.cwd };
}

export function continueStartFailure(reason: string): ContinueProblem {
  const params = { reason };
  return { code: "continue.failed", params, text: messageText("continue.failed", params) };
}

/** One continue problem as a chat-scoped warning in the message bar. */
export function raiseContinueProblem(
  center: Pick<MessageCenter, "raise"> | undefined,
  chatId: string,
  problem: ContinueProblem,
  options: { readonly targetTabId?: string; readonly log?: (line: string) => void } = {},
): void {
  if (center === undefined) {
    options.log?.(`continue: ${problem.text}`);
    return;
  }
  raiseUnchecked(
    center,
    problem.code,
    { kind: "chat", chatId },
    problem.params,
    options.targetTabId === undefined ? {} : { targetTabId: options.targetTabId },
  );
}

