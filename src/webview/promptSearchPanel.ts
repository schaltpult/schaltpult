// "Search earlier messages" over the transcript, in the web app and in VS Code.

import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { noPromptsText, PROMPT_SEARCH_COPY, searchPrompts } from "../presentation/promptSearch.js";
import type { EarlierPrompt } from "../wire/protocol.js";
import { h } from "./dom.js";
import { createPickPanel, MAX_SHOWN_TEXT, pickNote, type PickPanel } from "./pickPanel.js";

type PromptSearchEnv = {
  /** Ask the host; it answers through `show`. False when there is no connection. */
  request(): boolean;
  choose(text: string): void;
  transcript: HTMLElement;
  restoreFocus(): void;
};

export type PromptSearchPanel = Omit<PickPanel<EarlierPrompt>, "show"> & {
  show(answer: { prompts: readonly EarlierPrompt[]; saving: boolean }): void;
};

export function createPromptSearchPanel(container: HTMLElement, env: PromptSearchEnv): PromptSearchPanel {
  let saving = true;
  const panel = createPickPanel<EarlierPrompt>(container, {
    role: "prompt-search",
    copy: { ...PROMPT_SEARCH_COPY, label: COMMAND_COPY["transcript.searchEarlier"].label },
    request: env.request,
    search: searchPrompts,
    row(prompt) {
      const text = h("div", "prompt-row-text");
      text.textContent = prompt.text.trim().slice(0, MAX_SHOWN_TEXT);
      const about = h("div", "prompt-row-about");
      about.textContent = [prompt.title, new Date(prompt.at).toLocaleDateString()].filter(part => part !== undefined && part !== "").join(" · ");
      return [text, about];
    },
    note: count => pickNote(count, {
      noun: { one: "message", many: "messages" },
      order: "newest",
      empty: () => noPromptsText({ total: count.total, saving }),
      noMatch: () => noPromptsText({ total: count.total, saving }),
    }),
    choose: prompt => env.choose(prompt.text),
    transcript: env.transcript,
    restoreFocus: env.restoreFocus,
  });
  return {
    ...panel,
    show(answer) {
      saving = answer.saving;
      panel.show(answer.prompts);
    },
  };
}
