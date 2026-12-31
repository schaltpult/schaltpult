// "Continue with another agent": choose the other agent and how much of the
// displayed chat goes into its new chat's message box.

import type { ContinueScope } from "../domain/continueWith.js";
import { CONTINUE_TEXT_LIMIT } from "../domain/continueWith.js";
import { CONTINUE_WITH_COPY } from "../presentation/continueWith.js";
import type { ContinueAgentView, ContinueOptionsAnswer } from "../wire/protocol.js";
import type { Dialog, MenuPage } from "./chatMenu.js";
import { choice, createQuestions, runPageRequest, words } from "./questions.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";

type ContinueWithHost = {
  /** Undefined when the connection is lost. */
  ask(): Promise<ContinueOptionsAnswer | undefined>;
  submit(agent: string, scope: ContinueScope): void;
  tell(text: string): void;
  refresh(): void;
  close(): void;
};

export function continueWithPage(host: ContinueWithHost, theme: Theme): MenuPage {
  let answer: ContinueOptionsAnswer | undefined;
  let lost = false;
  runPageRequest(() => host.ask(), next => {
    if (next === undefined) lost = true;
    else answer = next;
    host.refresh();
  });
  const questions = createQuestions(theme, host.close);

  const dialogFor = (agent: ContinueAgentView): Dialog => {
    const name = cleanLine(agent.displayName);
    return () => ({
      key: "continue-with",
      title: cleanLine(CONTINUE_WITH_COPY.withAgent({ agent: name })),
      rows: [
        words(cleanLine(CONTINUE_WITH_COPY.warning({ agent: name }))),
        words(cleanLine(CONTINUE_WITH_COPY.toolsLeftOut)),
        words(cleanLine(CONTINUE_WITH_COPY.unsent)),
        words(cleanLine(CONTINUE_WITH_COPY.limit({ limit: CONTINUE_TEXT_LIMIT }))),
        choice(CONTINUE_WITH_COPY.whole, () => { host.close(); host.submit(agent.name, "whole"); }),
        choice(CONTINUE_WITH_COPY.last, () => { host.close(); host.submit(agent.name, "last"); }),
        questions.answer(CONTINUE_WITH_COPY.cancel),
      ],
    });
  };

  return {
    title: CONTINUE_WITH_COPY.title,
    note: () => lost
      ? CONTINUE_WITH_COPY.notConnected
      : answer === undefined
        ? CONTINUE_WITH_COPY.loading
        : answer.agents.length === 0
          ? CONTINUE_WITH_COPY.empty
          : CONTINUE_WITH_COPY.help,
    entries: () => (answer?.agents ?? []).map(agent => ({
      id: `agent:${agent.name}`,
      label: cleanLine(agent.displayName),
      detail: cleanLine(agent.name),
      ask: () => dialogFor(agent),
    })),
  };
}
