// "Your messages in this chat" over the transcript: pick one to go to it.

import { OWN_PROMPTS_COPY, ownPrompts, positionText, searchOwnPrompts, type OwnPrompt } from "../presentation/ownPrompts.js";
import { h } from "./dom.js";
import { createPickPanel, type PickPanel } from "./pickPanel.js";

export type OwnPromptsEnv = {
  items(): readonly object[];
  goTo(id: string): void;
  transcript: HTMLElement;
  restoreFocus(): void;
};

export type OwnPromptsPanel = Omit<PickPanel<OwnPrompt>, "show" | "setConnectionLive">;

export function createOwnPromptsPanel(container: HTMLElement, env: OwnPromptsEnv): OwnPromptsPanel {
  const panel = createPickPanel<OwnPrompt>(container, {
    role: "own-prompts",
    copy: { title: OWN_PROMPTS_COPY.title, label: OWN_PROMPTS_COPY.search, placeholder: OWN_PROMPTS_COPY.search, loading: "" },
    request: () => true, // the rows are here already
    search: searchOwnPrompts,
    row(prompt) {
      const text = h("div", "prompt-row-text prompt-row-line");
      text.textContent = prompt.firstLine;
      const about = h("div", "prompt-row-about");
      about.textContent = positionText(prompt);
      return [text, about];
    },
    note: ({ found, shown, total }) => total === 0 ? OWN_PROMPTS_COPY.empty
      : found === 0 ? OWN_PROMPTS_COPY.noMatch
        : found > shown ? `The newest ${shown} of ${found} are shown.` : `${found} ${found === 1 ? "message" : "messages"}`,
    choose: prompt => env.goTo(prompt.id),
    transcript: env.transcript,
    restoreFocus: env.restoreFocus,
  });
  return {
    ...panel,
    open() {
      const showing = panel.isOpen();
      panel.open();
      if (!showing) panel.show(ownPrompts(env.items()));
    },
  };
}
